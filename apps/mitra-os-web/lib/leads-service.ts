import crypto from "crypto";
import {
  leadPayloadSchema,
  type LeadRecord,
  type WebhookStatus,
} from "./lead-schema";
import {
  createFirestoreLeadStore,
  type FirestoreLeadStore,
} from "./firestore-rest";

const DEFAULT_RATE_LIMIT_MAX = 10;
const DEFAULT_RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000; // 10 minutes
const WEBHOOK_TIMEOUT_MS = 5000;

interface RateLimitBucket {
  timestamps: number[];
}

const ipBuckets = new Map<string, RateLimitBucket>();

export function resetRateLimiter() {
  ipBuckets.clear();
}

export function checkRateLimit(
  ip: string,
  options?: { maxRequests?: number; windowMs?: number; nowMs?: number }
): { allowed: boolean; retryAfterSeconds: number } {
  const maxRequests = options?.maxRequests ?? DEFAULT_RATE_LIMIT_MAX;
  const windowMs = options?.windowMs ?? DEFAULT_RATE_LIMIT_WINDOW_MS;
  const nowMs = options?.nowMs ?? Date.now();
  const key = ip || "unknown";

  const bucket = ipBuckets.get(key) ?? { timestamps: [] };
  bucket.timestamps = bucket.timestamps.filter((ts) => nowMs - ts < windowMs);

  if (bucket.timestamps.length >= maxRequests) {
    const oldest = bucket.timestamps[0];
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((windowMs - (nowMs - oldest)) / 1000)
    );
    ipBuckets.set(key, bucket);
    return { allowed: false, retryAfterSeconds };
  }

  bucket.timestamps.push(nowMs);
  ipBuckets.set(key, bucket);
  return { allowed: true, retryAfterSeconds: 0 };
}

export function extractClientIp(
  headers: Record<string, string | string[] | undefined>,
  fallbackIp?: string
): string {
  const forwarded = headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim()) {
    return forwarded.split(",")[0].trim();
  }
  if (Array.isArray(forwarded) && forwarded.length > 0) {
    return forwarded[0].split(",")[0].trim();
  }
  const realIp = headers["x-real-ip"];
  if (typeof realIp === "string" && realIp.trim()) {
    return realIp.trim();
  }
  return fallbackIp || "unknown";
}

export function generateLeadId(now: Date = new Date()): string {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, "0");
  const d = String(now.getUTCDate()).padStart(2, "0");
  const rand = crypto.randomBytes(4).toString("hex").toUpperCase();
  return `DM-${y}${m}${d}-${rand}`;
}

export function signWebhookPayload(
  rawBody: string,
  timestamp: string,
  secret: string
): string {
  const digest = crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody}`)
    .digest("hex");
  return `sha256=${digest}`;
}

export async function dispatchN8nWebhook(
  event: "lead.created" | "lead.payment_verified",
  payload: Record<string, unknown>,
  deps?: {
    fetchImpl?: typeof fetch;
    webhookUrl?: string;
    webhookSecret?: string;
    timeoutMs?: number;
  }
): Promise<{ status: WebhookStatus; error: string | null }> {
  const webhookUrl = deps?.webhookUrl ?? process.env.N8N_LEAD_WEBHOOK_URL;
  const webhookSecret = deps?.webhookSecret ?? process.env.N8N_WEBHOOK_SECRET ?? "";
  const fetchImpl = deps?.fetchImpl ?? fetch;
  const timeoutMs = deps?.timeoutMs ?? WEBHOOK_TIMEOUT_MS;

  if (!webhookUrl) {
    return {
      status: "pending_retry",
      error: "N8N_LEAD_WEBHOOK_URL is not configured",
    };
  }

  const timestamp = new Date().toISOString();
  const bodyObj = {
    event,
    timestamp,
    data: payload,
  };
  const rawBody = JSON.stringify(bodyObj);

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-DukaanMitra-Event": event,
    "X-DukaanMitra-Timestamp": timestamp,
  };

  if (webhookSecret) {
    headers["X-DukaanMitra-Signature"] = signWebhookPayload(
      rawBody,
      timestamp,
      webhookSecret
    );
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(webhookUrl, {
        method: "POST",
        headers,
        body: rawBody,
        signal: controller.signal,
      });

      if (response.ok) {
        return { status: "delivered", error: null };
      }

      const errBody = await response.text().catch(() => "");
      return {
        status: "pending_retry",
        error: `n8n webhook responded with HTTP ${response.status}${errBody ? `: ${errBody.slice(0, 200)}` : ""}`,
      };
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    return {
      status: "pending_retry",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export interface LeadServiceResult {
  statusCode: number;
  headers?: Record<string, string>;
  body: Record<string, unknown>;
}

export interface LeadServiceDeps {
  store?: FirestoreLeadStore;
  fetchImpl?: typeof fetch;
  webhookUrl?: string;
  webhookSecret?: string;
  rateLimitMax?: number;
  rateLimitWindowMs?: number;
}

export async function handleLeadSubmission(
  rawBody: unknown,
  clientIp: string,
  deps?: LeadServiceDeps
): Promise<LeadServiceResult> {
  // 1. Parse JSON body if received as string
  let parsedInput: unknown = rawBody;
  if (typeof rawBody === "string") {
    try {
      parsedInput = JSON.parse(rawBody);
    } catch {
      return {
        statusCode: 400,
        body: { error: "Invalid JSON request body." },
      };
    }
  }

  if (!parsedInput || typeof parsedInput !== "object") {
    return {
      statusCode: 400,
      body: { error: "Request body must be a JSON object." },
    };
  }

  // 2. Honeypot check before rate-limit consumption or persistence
  const honeypotValue = (parsedInput as Record<string, unknown>).website;
  if (typeof honeypotValue === "string" && honeypotValue.trim().length > 0) {
    return {
      statusCode: 400,
      body: { error: "Submission rejected." },
    };
  }

  // 3. Per-IP rate limiting
  const rateCheck = checkRateLimit(clientIp, {
    maxRequests: deps?.rateLimitMax,
    windowMs: deps?.rateLimitWindowMs,
  });
  if (!rateCheck.allowed) {
    return {
      statusCode: 429,
      headers: { "Retry-After": String(rateCheck.retryAfterSeconds) },
      body: {
        error: "Too many requests. Please wait a few minutes and try again.",
        retryAfterSeconds: rateCheck.retryAfterSeconds,
      },
    };
  }

  // 4. Validate payload with Zod
  const validation = leadPayloadSchema.safeParse(parsedInput);
  if (!validation.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of validation.error.issues) {
      const pathKey = issue.path.join(".") || "form";
      if (!fieldErrors[pathKey]) {
        fieldErrors[pathKey] = issue.message;
      }
    }
    return {
      statusCode: 400,
      body: {
        error: validation.error.issues[0]?.message || "Invalid lead details.",
        fieldErrors,
      },
    };
  }

  const valid = validation.data;
  const nowIso = new Date().toISOString();
  const leadId = generateLeadId();

  const cleanUtm: Record<string, string> = {};
  if (valid.utm) {
    for (const [k, v] of Object.entries(valid.utm)) {
      if (v) cleanUtm[k] = v;
    }
  }

  const leadRecord: LeadRecord = {
    leadId,
    name: valid.name,
    phone: valid.phone,
    email: valid.email ?? null,
    businessName: valid.businessName ?? null,
    planInterest: valid.planInterest ?? null,
    message: valid.message ?? null,
    sourceRoute: valid.sourceRoute,
    ctaAction: valid.ctaAction,
    utm: cleanUtm,
    webhook_status: "pending",
    webhook_attempts: 0,
    webhook_delivered_at: null,
    webhook_last_error: null,
    payment_status: "none",
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  // 5. Persist lead to Firestore before returning confirmation
  const store = deps?.store ?? createFirestoreLeadStore(deps?.fetchImpl);
  try {
    await store.createLead(leadId, leadRecord as unknown as Record<string, unknown>);
  } catch (err) {
    console.error("Failed to persist lead to Firestore:", err);
    return {
      statusCode: 500,
      body: {
        error: "We could not save your request right now. Please try again in a moment.",
      },
    };
  }

  // 6. Dispatch signed webhook to n8n (decoupled from HTTP 201 persistence response)
  const webhookResult = await dispatchN8nWebhook(
    "lead.created",
    {
      leadId,
      name: leadRecord.name,
      phone: leadRecord.phone,
      email: leadRecord.email,
      businessName: leadRecord.businessName,
      planInterest: leadRecord.planInterest,
      message: leadRecord.message,
      sourceRoute: leadRecord.sourceRoute,
      ctaAction: leadRecord.ctaAction,
      utm: leadRecord.utm,
      createdAt: leadRecord.createdAt,
    },
    {
      fetchImpl: deps?.fetchImpl,
      webhookUrl: deps?.webhookUrl,
      webhookSecret: deps?.webhookSecret,
    }
  );

  // 7. Record webhook delivery status on the Firestore lead document
  const updatedAt = new Date().toISOString();
  try {
    await store.patchLead(leadId, {
      webhook_status: webhookResult.status,
      webhook_attempts: 1,
      webhook_delivered_at: webhookResult.status === "delivered" ? updatedAt : null,
      webhook_last_error: webhookResult.error,
      updatedAt,
    });
  } catch (patchErr) {
    // Lead is already durably stored; log patch error without failing the user
    console.error("Failed to update lead webhook_status in Firestore:", patchErr);
  }

  return {
    statusCode: 201,
    body: {
      success: true,
      leadId,
      referenceId: leadId,
      webhookStatus: webhookResult.status,
      message: "Your request has been received. Our team will connect with you shortly.",
    },
  };
}

export async function recordVerifiedPaymentOnLead(
  params: {
    leadId: string;
    orderId: string;
    paymentId: string;
    planName?: string;
    amount?: number;
  },
  deps?: {
    store?: FirestoreLeadStore;
    fetchImpl?: typeof fetch;
    webhookUrl?: string;
    webhookSecret?: string;
  }
): Promise<void> {
  const store = deps?.store ?? createFirestoreLeadStore(deps?.fetchImpl);
  const paidAt = new Date().toISOString();

  try {
    await store.patchLead(params.leadId, {
      payment_status: "verified",
      razorpay_order_id: params.orderId,
      razorpay_payment_id: params.paymentId,
      paid_plan: params.planName ?? null,
      paid_amount_inr: params.amount ?? null,
      paid_at: paidAt,
      updatedAt: paidAt,
    });
  } catch (err) {
    console.error("Failed to record verified payment on lead:", err);
  }

  await dispatchN8nWebhook(
    "lead.payment_verified",
    {
      leadId: params.leadId,
      razorpay_order_id: params.orderId,
      razorpay_payment_id: params.paymentId,
      planName: params.planName ?? null,
      amount: params.amount ?? null,
      paidAt,
    },
    {
      fetchImpl: deps?.fetchImpl,
      webhookUrl: deps?.webhookUrl,
      webhookSecret: deps?.webhookSecret,
    }
  );
}
