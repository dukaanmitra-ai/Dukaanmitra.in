import { describe, it, expect, beforeEach, vi } from "vitest";
import fs from "fs";
import path from "path";
import {
  leadPayloadSchema,
  normalizeIndianPhone,
} from "../../lib/lead-schema";
import {
  handleLeadSubmission,
  recordVerifiedPaymentOnLead,
  resetRateLimiter,
  signWebhookPayload,
} from "../../lib/leads-service";
import type { FirestoreLeadStore } from "../../lib/firestore-rest";

function createMockStore(): FirestoreLeadStore & {
  created: Array<{ leadId: string; data: Record<string, unknown> }>;
  patched: Array<{ leadId: string; fields: Record<string, unknown> }>;
} {
  const created: Array<{ leadId: string; data: Record<string, unknown> }> = [];
  const patched: Array<{ leadId: string; fields: Record<string, unknown> }> = [];

  return {
    created,
    patched,
    async createLead(leadId, data) {
      created.push({ leadId, data });
    },
    async patchLead(leadId, fields) {
      patched.push({ leadId, fields });
    },
  };
}

describe("leadPayloadSchema & phone normalization", () => {
  it("normalizes valid Indian mobile/WhatsApp numbers to +91 format", () => {
    expect(normalizeIndianPhone("9876543210")).toBe("+919876543210");
    expect(normalizeIndianPhone("+91 98765-43210")).toBe("+919876543210");
    expect(normalizeIndianPhone("09876543210")).toBe("+919876543210");
    expect(normalizeIndianPhone("919876543210")).toBe("+919876543210");
  });

  it("rejects invalid Indian phone numbers", () => {
    expect(normalizeIndianPhone("12345")).toBeNull();
    expect(normalizeIndianPhone("5123456789")).toBeNull();
    expect(normalizeIndianPhone("abcdefghij")).toBeNull();
  });

  it("validates a complete lead payload with optional email and UTM params", () => {
    const parsed = leadPayloadSchema.safeParse({
      name: "Rajesh Gupta",
      phone: "9876543210",
      email: "rajesh@guptakirana.in",
      businessName: "Gupta Kirana Store",
      planInterest: "Merchant Pro",
      message: "Need Studio OS onboarding",
      sourceRoute: "/contact",
      utm: {
        utm_source: "google",
        utm_medium: "cpc",
        utm_campaign: "kanpur_launch",
      },
    });

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.phone).toBe("+919876543210");
      expect(parsed.data.utm?.utm_source).toBe("google");
    }
  });
});

describe("handleLeadSubmission", () => {
  beforeEach(() => {
    resetRateLimiter();
  });

  it("persists to Firestore, dispatches signed n8n webhook, and returns HTTP 201 with delivered status", async () => {
    const store = createMockStore();
    const webhookSecret = "super-secret-n8n-key";
    type FetchInit = NonNullable<Parameters<typeof fetch>[1]>;
    const webhookCalls: Array<{ url: string; init: FetchInit }> = [];

    const mockFetch = vi.fn(async (url: string | URL | Request, init?: FetchInit) => {
      webhookCalls.push({ url: String(url), init: init ?? {} });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;

    const result = await handleLeadSubmission(
      {
        name: "Amit Verma",
        phone: "+91 98765 43210",
        email: "amit@vermastores.in",
        businessName: "Verma General Store",
        planInterest: "Growth + Supply",
        sourceRoute: "/pricing",
        ctaAction: "razorpay_checkout",
        utm: { utm_source: "meta", utm_campaign: "b2b_q4" },
      },
      "203.0.113.10",
      {
        store,
        fetchImpl: mockFetch,
        webhookUrl: "https://n8n.dukaanmitra.in/webhook/leads",
        webhookSecret,
      }
    );

    expect(result.statusCode).toBe(201);
    expect(result.body.success).toBe(true);
    expect(result.body.webhookStatus).toBe("delivered");
    expect(typeof result.body.leadId).toBe("string");

    // Firestore createLead was called with normalized phone & initial pending status
    expect(store.created).toHaveLength(1);
    expect(store.created[0].data.phone).toBe("+919876543210");
    expect(store.created[0].data.sourceRoute).toBe("/pricing");
    expect(store.created[0].data.utm).toEqual({
      utm_source: "meta",
      utm_campaign: "b2b_q4",
    });

    // n8n webhook was called with valid HMAC-SHA256 signature
    expect(webhookCalls).toHaveLength(1);
    expect(webhookCalls[0].url).toBe("https://n8n.dukaanmitra.in/webhook/leads");
    const headers = webhookCalls[0].init.headers as Record<string, string>;
    const rawBody = String(webhookCalls[0].init.body);
    const expectedSig = signWebhookPayload(
      rawBody,
      headers["X-DukaanMitra-Timestamp"],
      webhookSecret
    );
    expect(headers["X-DukaanMitra-Signature"]).toBe(expectedSig);
    expect(headers["X-DukaanMitra-Event"]).toBe("lead.created");

    // Firestore lead was patched to webhook_status: delivered
    expect(store.patched).toHaveLength(1);
    expect(store.patched[0].fields.webhook_status).toBe("delivered");
    expect(store.patched[0].fields.webhook_attempts).toBe(1);
  });

  it("decouples Firestore persistence from n8n outage and marks lead as pending_retry with HTTP 201", async () => {
    const store = createMockStore();
    const mockFetch = vi.fn(async () => {
      return new Response("Service Unavailable", { status: 503 });
    }) as unknown as typeof fetch;

    const result = await handleLeadSubmission(
      {
        name: "Priya Sharma",
        phone: "9811223344",
        sourceRoute: "/contact",
      },
      "203.0.113.11",
      {
        store,
        fetchImpl: mockFetch,
        webhookUrl: "https://n8n.dukaanmitra.in/webhook/leads",
      }
    );

    expect(result.statusCode).toBe(201);
    expect(result.body.success).toBe(true);
    expect(result.body.webhookStatus).toBe("pending_retry");
    expect(store.created).toHaveLength(1);
    expect(store.patched).toHaveLength(1);
    expect(store.patched[0].fields.webhook_status).toBe("pending_retry");
    expect(String(store.patched[0].fields.webhook_last_error)).toContain("503");
  });

  it("returns HTTP 500 and never calls n8n when Firestore persistence fails", async () => {
    const failingStore: FirestoreLeadStore = {
      async createLead() {
        throw new Error("Firestore unavailable");
      },
      async patchLead() {},
    };
    const mockFetch = vi.fn() as unknown as typeof fetch;

    const result = await handleLeadSubmission(
      {
        name: "Suresh Kumar",
        phone: "9876500001",
        sourceRoute: "/contact",
      },
      "203.0.113.12",
      {
        store: failingStore,
        fetchImpl: mockFetch,
        webhookUrl: "https://n8n.dukaanmitra.in/webhook/leads",
      }
    );

    expect(result.statusCode).toBe(500);
    expect(result.body.success).toBeUndefined();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("blocks bot submissions when hidden honeypot website field is populated", async () => {
    const store = createMockStore();
    const mockFetch = vi.fn() as unknown as typeof fetch;

    const result = await handleLeadSubmission(
      {
        name: "Spam Bot",
        phone: "9876543210",
        website: "https://spam-links.example",
        sourceRoute: "/contact",
      },
      "203.0.113.13",
      {
        store,
        fetchImpl: mockFetch,
        webhookUrl: "https://n8n.dukaanmitra.in/webhook/leads",
      }
    );

    expect(result.statusCode).toBe(400);
    expect(store.created).toHaveLength(0);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("enforces per-IP rate limiting with HTTP 429 and Retry-After header", async () => {
    const store = createMockStore();
    const mockFetch = vi.fn(async () => new Response("ok", { status: 200 })) as unknown as typeof fetch;

    for (let i = 0; i < 2; i++) {
      const okRes = await handleLeadSubmission(
        { name: "Merchant User", phone: "9876543210", sourceRoute: "/contact" },
        "203.0.113.99",
        {
          store,
          fetchImpl: mockFetch,
          webhookUrl: "https://n8n.dukaanmitra.in/webhook/leads",
          rateLimitMax: 2,
          rateLimitWindowMs: 60_000,
        }
      );
      expect(okRes.statusCode).toBe(201);
    }

    const limitedRes = await handleLeadSubmission(
      { name: "Merchant User", phone: "9876543210", sourceRoute: "/contact" },
      "203.0.113.99",
      {
        store,
        fetchImpl: mockFetch,
        webhookUrl: "https://n8n.dukaanmitra.in/webhook/leads",
        rateLimitMax: 2,
        rateLimitWindowMs: 60_000,
      }
    );

    expect(limitedRes.statusCode).toBe(429);
    expect(limitedRes.headers?.["Retry-After"]).toBeDefined();
  });
});

describe("recordVerifiedPaymentOnLead", () => {
  it("patches payment verification fields onto Firestore lead and notifies n8n", async () => {
    const store = createMockStore();
    const mockFetch = vi.fn(async () => new Response("ok", { status: 200 })) as unknown as typeof fetch;

    await recordVerifiedPaymentOnLead(
      {
        leadId: "DM-20261211-ABCD1234",
        orderId: "order_123",
        paymentId: "pay_456",
        planName: "Merchant Pro",
        amount: 299,
      },
      {
        store,
        fetchImpl: mockFetch,
        webhookUrl: "https://n8n.dukaanmitra.in/webhook/leads",
        webhookSecret: "secret-key",
      }
    );

    expect(store.patched).toHaveLength(1);
    expect(store.patched[0].leadId).toBe("DM-20261211-ABCD1234");
    expect(store.patched[0].fields.payment_status).toBe("verified");
    expect(store.patched[0].fields.razorpay_payment_id).toBe("pay_456");
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
});

describe("firestore.rules security guardrail", () => {
  it("denies unauthenticated client writes to the leads collection", () => {
    const rulesPath = path.resolve(__dirname, "../../firestore.rules");
    const rules = fs.readFileSync(rulesPath, "utf8");
    expect(rules).toContain("match /{document=**}");
    expect(rules).toContain("allow read, write: if false;");
    expect(rules).toMatch(/match \/leads\/\{leadId\}\s*\{[\s\S]*?allow write:\s*if false;/);
  });
});
