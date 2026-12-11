import crypto from "crypto";
import { describe, expect, it, vi } from "vitest";
import {
  PLAN_CATALOG,
  FirestoreDocRefLike,
  FirestoreLike,
  handleCreateOrder,
  handleRazorpayWebhook,
  handleVerifyPayment,
  verifyHmacSignature,
} from "../../server/razorpayPayments";

function createInMemoryFirestore(initialDocs: Record<string, Record<string, any>> = {}): {
  db: FirestoreLike;
  store: Map<string, Record<string, any>>;
} {
  const store = new Map<string, Record<string, any>>();
  for (const [path, data] of Object.entries(initialDocs)) {
    store.set(path, structuredClone(data));
  }

  const makeRef = (path: string): FirestoreDocRefLike => ({
    async get() {
      const data = store.get(path);
      return {
        exists: data !== undefined,
        data: () => (data ? structuredClone(data) : undefined),
      };
    },
    async set(data, options) {
      if (options?.merge && store.has(path)) {
        store.set(path, { ...store.get(path), ...structuredClone(data) });
      } else {
        store.set(path, structuredClone(data));
      }
    },
  });

  const db: FirestoreLike = {
    doc(path: string) {
      return makeRef(path);
    },
    async runTransaction(updateFn) {
      const tx = {
        get: (ref: FirestoreDocRefLike) => ref.get(),
        set: (
          ref: FirestoreDocRefLike,
          data: Record<string, any>,
          options?: { merge?: boolean },
        ) => ref.set(data, options),
      };
      return updateFn(tx);
    },
  };

  return { db, store };
}

function sign(payload: string, secret: string): string {
  return crypto.createHmac("sha256", secret).update(payload).digest("hex");
}

describe("razorpayPayments shared server module", () => {
  const validEnv = {
    RAZORPAY_KEY_ID: "rzp_test_12345",
    RAZORPAY_KEY_SECRET: "super_secret_key_999",
    RAZORPAY_WEBHOOK_SECRET: "webhook_secret_888",
  } as NodeJS.ProcessEnv;

  const mockAuth = {
    verifyIdToken: vi.fn(async (token: string) => {
      if (token === "valid-token") {
        return { uid: "uid_merchant_1", email: "merchant@shop.in" };
      }
      throw new Error("Invalid token");
    }),
  };

  it("rejects create-order and verify-payment when Razorpay credentials are unset", async () => {
    const { db } = createInMemoryFirestore();
    const createRes = await handleCreateOrder(
      { authorization: "Bearer valid-token", body: { planId: "merchant_pro" } },
      { env: {} as NodeJS.ProcessEnv, auth: mockAuth, db },
    );
    expect(createRes.status).toBe(500);

    const verifyRes = await handleVerifyPayment(
      {
        authorization: "Bearer valid-token",
        body: {
          razorpay_order_id: "order_1",
          razorpay_payment_id: "pay_1",
          razorpay_signature: "sig",
        },
      },
      { env: { RAZORPAY_KEY_ID: "rzp_test_1" } as NodeJS.ProcessEnv, auth: mockAuth, db },
    );
    expect(verifyRes.status).toBe(500);
  });

  it("returns HTTP 401 for unauthenticated create-order and verify-payment calls", async () => {
    const { db } = createInMemoryFirestore();

    const noHeaderCreate = await handleCreateOrder(
      { body: { planId: "merchant_pro" } },
      { env: validEnv, auth: mockAuth, db },
    );
    expect(noHeaderCreate.status).toBe(401);

    const badTokenVerify = await handleVerifyPayment(
      {
        authorization: "Bearer invalid-token",
        body: {
          razorpay_order_id: "order_1",
          razorpay_payment_id: "pay_1",
          razorpay_signature: "sig",
        },
      },
      { env: validEnv, auth: mockAuth, db },
    );
    expect(badTokenVerify.status).toBe(401);
  });

  it("enforces server-side plan catalog pricing and records pending order", async () => {
    const { db, store } = createInMemoryFirestore({
      "merchants/uid_merchant_1": { storeId: "store_abc" },
      "stores/store_abc": { ownerUid: "uid_merchant_1", name: "Gupta Kirana" },
    });

    const createOrderSpy = vi.fn(async (opts: any) => ({
      id: "order_rzp_001",
      amount: opts.amount,
      currency: opts.currency,
    }));

    const res = await handleCreateOrder(
      {
        authorization: "Bearer valid-token",
        body: { planId: "growth_supply", amount: 100 }, // client-tampered amount must be ignored
      },
      {
        env: validEnv,
        auth: mockAuth,
        db,
        createRazorpayClient: () => ({ orders: { create: createOrderSpy } }),
        now: () => new Date("2026-12-11T10:00:00.000Z"),
      },
    );

    expect(res.status).toBe(200);
    expect(res.body.order_id).toBe("order_rzp_001");
    expect(res.body.amount).toBe(PLAN_CATALOG.growth_supply.amountPaise);
    expect(createOrderSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 89900,
        currency: "INR",
        notes: { storeId: "store_abc", uid: "uid_merchant_1", planId: "growth_supply" },
      }),
    );
    expect(store.get("stores/store_abc/payments/order_rzp_001")).toMatchObject({
      status: "created",
      planId: "growth_supply",
      amount: 89900,
    });
  });

  it("returns HTTP 400 on invalid HMAC signature", async () => {
    const { db } = createInMemoryFirestore({
      "merchants/uid_merchant_1": { storeId: "store_abc" },
      "stores/store_abc": { ownerUid: "uid_merchant_1" },
    });

    const res = await handleVerifyPayment(
      {
        authorization: "Bearer valid-token",
        body: {
          razorpay_order_id: "order_rzp_001",
          razorpay_payment_id: "pay_rzp_001",
          razorpay_signature: "deadbeef",
        },
      },
      { env: validEnv, auth: mockAuth, db },
    );

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(verifyHmacSignature("a|b", "short", "secret")).toBe(false);
    expect(verifyHmacSignature("a|b", sign("a|b", ""), "")).toBe(false);
  });

  it("verifies valid payment, persists payment + subscription, and is idempotent on duplicate calls", async () => {
    const { db, store } = createInMemoryFirestore({
      "merchants/uid_merchant_1": { storeId: "store_abc" },
      "stores/store_abc": { ownerUid: "uid_merchant_1", name: "Gupta Kirana" },
      "stores/store_abc/payments/order_rzp_002": {
        orderId: "order_rzp_002",
        storeId: "store_abc",
        uid: "uid_merchant_1",
        planId: "merchant_pro",
        amount: 29900,
        status: "created",
      },
    });

    const signature = sign("order_rzp_002|pay_rzp_002", validEnv.RAZORPAY_KEY_SECRET!);
    const fixedNow = new Date("2026-12-11T10:00:00.000Z");

    const first = await handleVerifyPayment(
      {
        authorization: "Bearer valid-token",
        body: {
          razorpay_order_id: "order_rzp_002",
          razorpay_payment_id: "pay_rzp_002",
          razorpay_signature: signature,
        },
      },
      { env: validEnv, auth: mockAuth, db, now: () => fixedNow },
    );

    expect(first.status).toBe(200);
    expect(first.body.success).toBe(true);
    expect(first.body.alreadyProcessed).toBe(false);

    const paymentDoc = store.get("stores/store_abc/payments/order_rzp_002");
    const storeDoc = store.get("stores/store_abc");
    expect(paymentDoc?.status).toBe("captured");
    expect(storeDoc?.subscription).toMatchObject({
      planId: "merchant_pro",
      planName: "Merchant Pro",
      status: "active",
      orderId: "order_rzp_002",
      paymentId: "pay_rzp_002",
    });
    const firstPeriodEnd = storeDoc?.subscription?.currentPeriodEnd;

    // Duplicate callback must be idempotent and not extend subscription again
    const second = await handleVerifyPayment(
      {
        authorization: "Bearer valid-token",
        body: {
          razorpay_order_id: "order_rzp_002",
          razorpay_payment_id: "pay_rzp_002",
          razorpay_signature: signature,
        },
      },
      { env: validEnv, auth: mockAuth, db, now: () => new Date("2026-12-12T10:00:00.000Z") },
    );

    expect(second.status).toBe(200);
    expect(second.body.alreadyProcessed).toBe(true);
    expect(store.get("stores/store_abc")?.subscription?.currentPeriodEnd).toBe(firstPeriodEnd);
  });

  it("reconciles payment.captured webhook idempotently and rejects invalid webhook signatures", async () => {
    const { db, store } = createInMemoryFirestore({
      "stores/store_webhook": { ownerUid: "uid_merchant_2", name: "Patel Mart" },
    });

    const rawBody = JSON.stringify({
      event: "payment.captured",
      payload: {
        payment: {
          entity: {
            id: "pay_wh_001",
            order_id: "order_wh_001",
            amount: 89900,
            currency: "INR",
            notes: {
              storeId: "store_webhook",
              uid: "uid_merchant_2",
              planId: "growth_supply",
            },
          },
        },
      },
    });

    // Missing secret -> 500
    const missingSecret = await handleRazorpayWebhook(
      { rawBody, signature: "anything" },
      { env: {} as NodeJS.ProcessEnv, db },
    );
    expect(missingSecret.status).toBe(500);

    // Invalid signature -> 400
    const badSig = await handleRazorpayWebhook(
      { rawBody, signature: "bad_sig" },
      { env: validEnv, db },
    );
    expect(badSig.status).toBe(400);

    // Valid signature -> 200 and persists payment + subscription
    const validSig = sign(rawBody, validEnv.RAZORPAY_WEBHOOK_SECRET!);
    const ok1 = await handleRazorpayWebhook(
      { rawBody, signature: validSig },
      { env: validEnv, db, now: () => new Date("2026-12-11T12:00:00.000Z") },
    );
    expect(ok1.status).toBe(200);
    expect(ok1.body.alreadyProcessed).toBe(false);
    expect(store.get("stores/store_webhook/payments/order_wh_001")?.status).toBe("captured");
    expect(store.get("stores/store_webhook")?.subscription?.planId).toBe("growth_supply");

    const periodEndAfterFirst = store.get("stores/store_webhook")?.subscription?.currentPeriodEnd;

    // Duplicate webhook -> idempotent
    const ok2 = await handleRazorpayWebhook(
      { rawBody, signature: validSig },
      { env: validEnv, db, now: () => new Date("2026-12-15T12:00:00.000Z") },
    );
    expect(ok2.status).toBe(200);
    expect(ok2.body.alreadyProcessed).toBe(true);
    expect(store.get("stores/store_webhook")?.subscription?.currentPeriodEnd).toBe(
      periodEndAfterFirst,
    );
  });
});
