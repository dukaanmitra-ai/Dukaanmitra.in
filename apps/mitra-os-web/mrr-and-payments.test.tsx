import React from "react";
import crypto from "crypto";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

vi.mock("./firebase", () => ({
  db: {},
}));

vi.mock("firebase/firestore", () => ({
  collection: vi.fn(() => ({})),
  query: vi.fn(() => ({})),
  orderBy: vi.fn(() => ({})),
  limit: vi.fn(() => ({})),
  startAfter: vi.fn(() => ({})),
  count: vi.fn(() => ({})),
  sum: vi.fn(() => ({})),
  getDocs: vi.fn(async () => ({ docs: [] })),
  getAggregateFromServer: vi.fn(async () => ({
    data: () => ({ totalStores: 0, totalSales: 0, totalUdhaar: 0 }),
  })),
}));

import { AdminDashboard } from "./components/AdminDashboard";
import {
  getTemporalForecast,
  getSystemOptimization,
  generateOpsDailySummary,
} from "./services/geminiService";
import verifyPaymentHandler from "./api/verify-payment";

describe("AdminDashboard live MRR and empty state", () => {
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
  });

  it("renders explicit empty state when zero stores exist and zero dummy stores", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        total_mrr_inr: 0,
        currency: "INR",
        active_paid_subscriptions: 0,
        active_free_subscriptions: 0,
        total_active_subscriptions: 0,
        total_businesses: 0,
        pending_approvals: 0,
        mrr_growth_pct: null,
        paid_conversion_pct: 0,
        snapshots: [],
        stores: [],
      }),
    }) as unknown as typeof fetch;

    render(<AdminDashboard />);

    await waitFor(() => {
      expect(screen.getByTestId("empty-stores-state")).toBeTruthy();
    });

    expect(screen.getByText(/No stores onboarded yet/i)).toBeTruthy();
    expect(screen.queryByText(/Ramesh Inventory Business/i)).toBeNull();
    expect(screen.queryByText(/Suresh Supermart/i)).toBeNull();
    expect(screen.queryByText(/Gupta General Store/i)).toBeNull();
    expect(screen.queryByText(/Sharma Daily Needs/i)).toBeNull();
    expect(screen.queryByText("+24%")).toBeNull();
    expect(screen.queryByText("-12%")).toBeNull();
  });

  it("renders live MRR, snapshot growth percentage, and real backend stores", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        total_mrr_inr: 898,
        currency: "INR",
        active_paid_subscriptions: 2,
        active_free_subscriptions: 1,
        total_active_subscriptions: 3,
        total_businesses: 3,
        pending_approvals: 1,
        mrr_growth_pct: 20.5,
        paid_conversion_pct: 66.7,
        snapshots: [
          {
            snapshot_date: "2026-12-10",
            total_mrr_inr: 745,
            active_paid_subscriptions: 2,
            active_free_subscriptions: 1,
            total_businesses: 3,
            pending_approvals: 0,
          },
          {
            snapshot_date: "2026-12-11",
            total_mrr_inr: 898,
            active_paid_subscriptions: 2,
            active_free_subscriptions: 1,
            total_businesses: 3,
            pending_approvals: 1,
          },
        ],
        stores: [
          {
            id: "biz-live-1",
            name: "Jaipur Kirana Mart",
            kind: "retail",
            plan_tier: "gold_599",
            subscription_status: "active",
            monthly_fee: 599,
            total_sales: 25000,
            total_udhaar: 1200,
            created_at: "2026-12-11T00:00:00Z",
          },
        ],
      }),
    }) as unknown as typeof fetch;

    render(<AdminDashboard />);

    await waitFor(() => {
      expect(screen.getByText("Jaipur Kirana Mart")).toBeTruthy();
    });

    expect(screen.getByText("₹898")).toBeTruthy();
    expect(screen.getByText("+20.5%")).toBeTruthy();
    expect(screen.getByText("66.7%")).toBeTruthy();
    expect(screen.getByText(/1 Pending Approval/i)).toBeTruthy();
  });
});

describe("geminiService live Core Brain endpoints & graceful error states", () => {
  const origFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = origFetch;
  });

  it("fetches dynamic forecast, optimization, and ops summary from /api/v1/core-brain/", async () => {
    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("/mrr/forecast")) {
        return {
          ok: true,
          json: async () => ({
            predicted_revenue: [900, 920, 940, 960, 980, 1000, 1020],
            confidence_interval: "92%",
            growth_strategy: "Accelerate Silver-to-Gold upgrades",
            current_mrr_inr: 898,
          }),
        };
      }
      if (url.includes("/ops/optimization")) {
        return {
          ok: true,
          json: async () => ({
            diagnosis: "Database healthy (WAL=True)",
            patch_code: "NO_ACTION_REQUIRED",
            impact_analysis: "Low",
            architect_note: "Evaluated",
          }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          latency: "4ms",
          throughput: 42,
          errorRate: "0.00%",
          activeShards: 1,
          aiAccuracy: "deterministic",
          summary: "MRR ₹898 across 2 paid shops.",
          cpuLoad: "healthy",
          mrr_inr: 898,
        }),
      };
    }) as unknown as typeof fetch;

    const forecast = await getTemporalForecast([]);
    expect(forecast.ok).toBe(true);
    expect(forecast.predicted_revenue).toEqual([900, 920, 940, 960, 980, 1000, 1020]);

    const opt = await getSystemOptimization("check", "platform");
    expect(opt.ok).toBe(true);
    expect(opt.patch_code).toBe("NO_ACTION_REQUIRED");

    const ops = await generateOpsDailySummary();
    expect(ops.ok).toBe(true);
    expect(ops.mrr_inr).toBe(898);
  });

  it("returns explicit error states when backend is unreachable", async () => {
    globalThis.fetch = vi
      .fn()
      .mockRejectedValue(new Error("Network unreachable")) as unknown as typeof fetch;

    const forecast = await getTemporalForecast([]);
    expect(forecast.ok).toBe(false);
    expect(forecast.predicted_revenue).toEqual([]);
    expect(forecast.error).toContain("Network unreachable");

    const ops = await generateOpsDailySummary();
    expect(ops.ok).toBe(false);
    expect(ops.summary).toContain("unavailable");
    expect(ops.error).toContain("Network unreachable");
  });
});

describe("api/verify-payment serverless handler", () => {
  const origFetch = globalThis.fetch;
  const origSecret = process.env.RAZORPAY_KEY_SECRET;

  beforeEach(() => {
    process.env.RAZORPAY_KEY_SECRET = "unit_test_rzp_secret";
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    if (origSecret === undefined) {
      delete process.env.RAZORPAY_KEY_SECRET;
    } else {
      process.env.RAZORPAY_KEY_SECRET = origSecret;
    }
  });

  function createMockRes() {
    let statusCode = 200;
    let body: unknown = null;
    return {
      status(code: number) {
        statusCode = code;
        return this;
      },
      json(data: unknown) {
        body = data;
        return this;
      },
      getStatus: () => statusCode,
      getBody: () => body,
    };
  }

  it("verifies HMAC-SHA256 signature and forwards business_id & plan_tier to FastAPI", async () => {
    const orderId = "order_123";
    const paymentId = "pay_456";
    const signature = crypto
      .createHmac("sha256", "unit_test_rzp_secret")
      .update(`${orderId}|${paymentId}`)
      .digest("hex");

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        idempotent_replay: false,
        payment_id: "uuid-1",
        subscription: { plan_tier: "silver_299", monthly_fee: 299 },
      }),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const req = {
      method: "POST",
      body: {
        razorpay_order_id: orderId,
        razorpay_payment_id: paymentId,
        razorpay_signature: signature,
        business_id: "biz_001",
        plan_tier: "silver_299",
        amount_inr: 299,
      },
    } as any;
    const res = createMockRes();

    await verifyPaymentHandler(req, res as any);

    expect(res.getStatus()).toBe(200);
    expect((res.getBody() as any).success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toContain("/api/v1/core-brain/payments/verify-and-persist");
    const sent = JSON.parse(init.body);
    expect(sent.business_id).toBe("biz_001");
    expect(sent.plan_tier).toBe("silver_299");
  });
});
