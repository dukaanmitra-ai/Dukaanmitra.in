import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { HelmetProvider } from "react-helmet-async";
import {
  CANONICAL_PLANS,
  PLAN_PRICE_SUMMARY,
  computePaidTillDate,
  normalizePlanId,
} from "../lib/plans";
import {
  computeCheckoutSignature,
  computeWebhookSignature,
  createAuthenticatedOrder,
  handleRazorpayWebhook,
  verifyAndProvisionPayment,
} from "../lib/server/billingService";
import Pricing from "../components/Pricing";
import { LoginPage } from "../components/LoginPage";
import { AuthSessionProvider } from "../contexts/AuthSessionContext";

function createInMemoryFirestore(initial: {
  stores?: Record<string, Record<string, any>>;
  merchants?: Record<string, Record<string, any>>;
  orders?: Record<string, Record<string, any>>;
}) {
  const collections: Record<string, Map<string, Record<string, any>>> = {
    stores: new Map(Object.entries(initial.stores || {})),
    merchants: new Map(Object.entries(initial.merchants || {})),
    orders: new Map(Object.entries(initial.orders || {})),
  };

  const getMap = (name: string) => {
    if (!collections[name]) collections[name] = new Map();
    return collections[name];
  };

  const makeDocRef = (colName: string, docId: string) => ({
    __colName: colName,
    __docId: docId,
    id: docId,
    get: async () => {
      const data = getMap(colName).get(docId);
      return {
        id: docId,
        exists: Boolean(data),
        data: () => (data ? { ...data } : undefined),
      };
    },
    set: async (data: Record<string, any>) => {
      getMap(colName).set(docId, { ...data });
    },
    update: async (patch: Record<string, any>) => {
      const existing = getMap(colName).get(docId) || {};
      getMap(colName).set(docId, { ...existing, ...patch });
    },
  });

  const db = {
    collection: (colName: string) => ({
      doc: (docId: string) => makeDocRef(colName, docId),
      where: (field: string, _op: string, value: any) => ({
        limit: () => ({
          get: async () => {
            const docs = Array.from(getMap(colName).entries())
              .filter(([, data]) => data[field] === value)
              .map(([id, data]) => ({
                id,
                ref: makeDocRef(colName, id),
                data: () => ({ ...data }),
              }));
            return { empty: docs.length === 0, docs };
          },
        }),
      }),
    }),
    runTransaction: async <T,>(fn: (tx: any) => Promise<T>): Promise<T> => {
      const tx = {
        get: async (ref: any) => ref.get(),
        update: (ref: any, patch: Record<string, any>) => {
          const existing = getMap(ref.__colName).get(ref.__docId) || {};
          getMap(ref.__colName).set(ref.__docId, { ...existing, ...patch });
        },
      };
      return fn(tx);
    },
  };

  return { db: db as any, collections };
}

describe("Canonical plan catalog", () => {
  it("defines exactly three canonical tiers with unified INR rates", () => {
    expect(CANONICAL_PLANS.map((p) => p.id)).toEqual([
      "khata_basic",
      "merchant_pro",
      "growth_supply",
    ]);
    expect(CANONICAL_PLANS.map((p) => p.monthlyPriceInr)).toEqual([0, 299, 899]);
    expect(CANONICAL_PLANS.map((p) => p.monthlyPricePaise)).toEqual([
      0, 29900, 89900,
    ]);
    expect(PLAN_PRICE_SUMMARY).toBe("₹0 / ₹299 / ₹899");
  });

  it("normalizes legacy plan identifiers safely", () => {
    expect(normalizePlanId("free")).toBe("khata_basic");
    expect(normalizePlanId("basic")).toBe("khata_basic");
    expect(normalizePlanId("pro")).toBe("merchant_pro");
    expect(normalizePlanId("enterprise")).toBe("growth_supply");
    expect(normalizePlanId("growth_supply")).toBe("growth_supply");
  });

  it("computes a 30-day paid_till timestamp", () => {
    const start = new Date("2026-12-01T00:00:00.000Z");
    const end = computePaidTillDate(start);
    expect(end.toISOString()).toBe("2026-12-31T00:00:00.000Z");
  });
});

describe("Authenticated order creation and atomic provisioning", () => {
  const SECRET = "test_rzp_key_secret_123";
  const WEBHOOK_SECRET = "test_rzp_webhook_secret_456";

  it("returns 401 when Authorization token is missing or invalid", async () => {
    const { db } = createInMemoryFirestore({});
    const res = await createAuthenticatedOrder(
      {
        authorizationHeader: undefined,
        body: { planId: "merchant_pro", storeId: "store_1" },
      },
      {
        db,
        verifyToken: async () => null,
      }
    );
    expect(res.status).toBe(401);
  });

  it("ignores client-supplied tampered amount and persists order with canonical catalog price", async () => {
    const { db, collections } = createInMemoryFirestore({
      stores: {
        store_1: {
          name: "Sharma Kirana",
          ownerUid: "uid_merchant_1",
        },
      },
    });

    const createSpy = vi.fn().mockResolvedValue({
      id: "order_rzp_001",
      amount: 29900,
      currency: "INR",
    });

    const res = await createAuthenticatedOrder(
      {
        authorizationHeader: "Bearer valid_token",
        body: {
          planId: "merchant_pro",
          storeId: "store_1",
          amount: 100, // Tampered amount must be ignored!
        },
      },
      {
        db,
        verifyToken: async () => ({ uid: "uid_merchant_1" }),
        razorpay: { orders: { create: createSpy } },
      }
    );

    expect(res.status).toBe(200);
    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 29900,
        currency: "INR",
      })
    );
    expect(res.body.amount).toBe(29900);
    expect(res.body.order_id).toBe("order_rzp_001");

    const savedOrder = collections.orders.get("order_rzp_001");
    expect(savedOrder).toBeDefined();
    expect(savedOrder?.status).toBe("created");
    expect(savedOrder?.planId).toBe("merchant_pro");
    expect(savedOrder?.amount).toBe(299);
    expect(savedOrder?.storeId).toBe("store_1");
    expect(savedOrder?.userId).toBe("uid_merchant_1");
  });

  it("verifies HMAC signature, provisions store atomically, and is idempotent on duplicate calls", async () => {
    const t0 = new Date("2026-12-11T10:00:00.000Z");
    const t1 = new Date("2026-12-15T10:00:00.000Z");

    const { db, collections } = createInMemoryFirestore({
      stores: {
        store_1: {
          name: "Sharma Kirana",
          ownerUid: "uid_merchant_1",
        },
      },
      orders: {
        order_rzp_001: {
          orderId: "order_rzp_001",
          planId: "merchant_pro",
          amount: 299,
          userId: "uid_merchant_1",
          storeId: "store_1",
          receipt: "rcpt_9482",
          status: "created",
        },
      },
    });

    const validSignature = computeCheckoutSignature(
      "order_rzp_001",
      "pay_rzp_999",
      SECRET
    );

    // Invalid signature must fail
    const badRes = await verifyAndProvisionPayment(
      {
        authorizationHeader: "Bearer valid_token",
        body: {
          razorpay_order_id: "order_rzp_001",
          razorpay_payment_id: "pay_rzp_999",
          razorpay_signature: "deadbeef".repeat(8),
        },
      },
      {
        db,
        verifyToken: async () => ({ uid: "uid_merchant_1" }),
        razorpayKeySecret: SECRET,
      }
    );
    expect(badRes.status).toBe(400);

    // First valid verification provisions the store
    const okRes = await verifyAndProvisionPayment(
      {
        authorizationHeader: "Bearer valid_token",
        body: {
          razorpay_order_id: "order_rzp_001",
          razorpay_payment_id: "pay_rzp_999",
          razorpay_signature: validSignature,
        },
      },
      {
        db,
        verifyToken: async () => ({ uid: "uid_merchant_1" }),
        razorpayKeySecret: SECRET,
        now: () => t0,
      }
    );

    expect(okRes.status).toBe(200);
    expect(okRes.body.success).toBe(true);
    expect(okRes.body.alreadyProcessed).toBe(false);
    expect(okRes.body.planId).toBe("merchant_pro");

    const expectedPaidTill = computePaidTillDate(t0).toISOString();
    expect(okRes.body.paid_till).toBe(expectedPaidTill);
    expect(collections.orders.get("order_rzp_001")?.status).toBe("paid");
    expect(collections.stores.get("store_1")?.plan).toBe("merchant_pro");
    expect(collections.stores.get("store_1")?.status).toBe("active");
    expect(
      (collections.stores.get("store_1")?.paid_till as Date).toISOString()
    ).toBe(expectedPaidTill);

    // Duplicate callback later must NOT extend paid_till a second time
    const dupRes = await verifyAndProvisionPayment(
      {
        authorizationHeader: "Bearer valid_token",
        body: {
          razorpay_order_id: "order_rzp_001",
          razorpay_payment_id: "pay_rzp_999",
          razorpay_signature: validSignature,
        },
      },
      {
        db,
        verifyToken: async () => ({ uid: "uid_merchant_1" }),
        razorpayKeySecret: SECRET,
        now: () => t1,
      }
    );

    expect(dupRes.status).toBe(200);
    expect(dupRes.body.alreadyProcessed).toBe(true);
    expect(dupRes.body.paid_till).toBe(expectedPaidTill);
    expect(
      (collections.stores.get("store_1")?.paid_till as Date).toISOString()
    ).toBe(expectedPaidTill);
  });

  it("handles payment.captured webhook idempotently", async () => {
    const t0 = new Date("2026-12-11T12:00:00.000Z");
    const t1 = new Date("2026-12-20T12:00:00.000Z");

    const { db, collections } = createInMemoryFirestore({
      stores: {
        store_2: {
          name: "Gupta General Store",
          ownerUid: "uid_merchant_2",
        },
      },
      orders: {
        order_rzp_002: {
          orderId: "order_rzp_002",
          planId: "growth_supply",
          amount: 899,
          userId: "uid_merchant_2",
          storeId: "store_2",
          receipt: "rcpt_5555",
          status: "created",
        },
      },
    });

    const rawBody = JSON.stringify({
      event: "payment.captured",
      payload: {
        payment: {
          entity: {
            id: "pay_webhook_1",
            order_id: "order_rzp_002",
            amount: 89900,
          },
        },
      },
    });

    const sig = computeWebhookSignature(rawBody, WEBHOOK_SECRET);

    const first = await handleRazorpayWebhook(
      { rawBody, signatureHeader: sig },
      { db, razorpayWebhookSecret: WEBHOOK_SECRET, now: () => t0 }
    );
    expect(first.status).toBe(200);
    expect(first.body.alreadyProcessed).toBe(false);
    expect(collections.stores.get("store_2")?.plan).toBe("growth_supply");
    expect(collections.stores.get("store_2")?.status).toBe("active");

    const firstExpiry = (
      collections.stores.get("store_2")?.paid_till as Date
    ).toISOString();

    // Duplicate webhook delivery must not extend paid_till
    const second = await handleRazorpayWebhook(
      { rawBody, signatureHeader: sig },
      { db, razorpayWebhookSecret: WEBHOOK_SECRET, now: () => t1 }
    );
    expect(second.status).toBe(200);
    expect(second.body.alreadyProcessed).toBe(true);
    expect(
      (collections.stores.get("store_2")?.paid_till as Date).toISOString()
    ).toBe(firstExpiry);
  });
});

describe("Unified pricing and login UI surfaces", () => {
  it("renders all three canonical tiers and routes Khata Basic to /login without WhatsApp redirect", () => {
    render(
      <HelmetProvider>
        <MemoryRouter initialEntries={["/pricing"]}>
          <Pricing />
        </MemoryRouter>
      </HelmetProvider>
    );

    expect(screen.getByText("Khata Basic")).toBeTruthy();
    expect(screen.getByText("Free Forever")).toBeTruthy();
    expect(screen.getByText("Merchant Pro")).toBeTruthy();
    expect(screen.getByText("₹299")).toBeTruthy();
    expect(screen.getByText("Growth + Supply")).toBeTruthy();
    expect(screen.getByText("₹899")).toBeTruthy();

    const getStartedLink = screen.getByRole("link", { name: /get started/i });
    expect(getStartedLink.getAttribute("href")).toBe("/login?plan=khata_basic");
  });

  it("displays canonical plan price summary (₹0 / ₹299 / ₹899) on LoginPage", () => {
    render(
      <HelmetProvider>
        <AuthSessionProvider>
          <MemoryRouter initialEntries={["/login?plan=khata_basic"]}>
            <LoginPage />
          </MemoryRouter>
        </AuthSessionProvider>
      </HelmetProvider>
    );

    expect(screen.getByText("Plans (₹0 / ₹299 / ₹899)")).toBeTruthy();
    expect(screen.queryByText(/₹599/)).toBeNull();
    expect(
      screen.getByText(/Starting on Khata Basic \(Free Forever\)/i)
    ).toBeTruthy();
  });
});
