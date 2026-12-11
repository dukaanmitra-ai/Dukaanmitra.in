import crypto from "crypto";
import Razorpay from "razorpay";
import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import firebaseConfig from "../firebase-applet-config.json";

export const PLAN_CATALOG = {
  merchant_pro: {
    id: "merchant_pro",
    name: "Merchant Pro",
    amountPaise: 29900,
    currency: "INR",
    durationDays: 30,
  },
  growth_supply: {
    id: "growth_supply",
    name: "Growth + Supply",
    amountPaise: 89900,
    currency: "INR",
    durationDays: 30,
  },
} as const;

export type PlanId = keyof typeof PLAN_CATALOG;

export interface SubscriptionRecord {
  planId: PlanId;
  planName: string;
  status: "active";
  orderId: string;
  paymentId: string;
  activatedAt: string;
  currentPeriodEnd: string;
  updatedAt: string;
}

export interface PaymentHandlerResult {
  status: number;
  body: Record<string, unknown>;
}

export interface RazorpayClientLike {
  orders: {
    create: (options: {
      amount: number;
      currency: string;
      receipt: string;
      notes?: Record<string, string>;
    }) => Promise<{ id: string; amount: number | string; currency: string }>;
    fetch?: (orderId: string) => Promise<{
      id: string;
      amount: number | string;
      currency: string;
      notes?: Record<string, string>;
    }>;
  };
}

export interface AuthVerifierLike {
  verifyIdToken: (token: string) => Promise<{ uid: string; email?: string }>;
}

export interface FirestoreDocSnapLike {
  exists: boolean;
  data: () => Record<string, any> | undefined;
}

export interface FirestoreDocRefLike {
  get: () => Promise<FirestoreDocSnapLike>;
  set: (
    data: Record<string, any>,
    options?: { merge?: boolean },
  ) => Promise<any>;
}

export interface FirestoreTransactionLike {
  get: (ref: FirestoreDocRefLike) => Promise<FirestoreDocSnapLike>;
  set: (
    ref: FirestoreDocRefLike,
    data: Record<string, any>,
    options?: { merge?: boolean },
  ) => any;
}

export interface FirestoreLike {
  doc: (path: string) => FirestoreDocRefLike;
  runTransaction: <T>(
    updateFn: (tx: FirestoreTransactionLike) => Promise<T>,
  ) => Promise<T>;
}

export interface PaymentServiceDeps {
  env?: NodeJS.ProcessEnv;
  auth?: AuthVerifierLike;
  db?: FirestoreLike;
  createRazorpayClient?: (keyId: string, keySecret: string) => RazorpayClientLike;
  now?: () => Date;
}

export function isValidPlanId(value: unknown): value is PlanId {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(PLAN_CATALOG, value);
}

export function verifyHmacSignature(
  payload: string | Buffer,
  receivedSignature: string | undefined,
  secret: string | undefined,
): boolean {
  if (!secret || !receivedSignature || typeof receivedSignature !== "string") {
    return false;
  }
  const expected = crypto
    .createHmac("sha256", secret)
    .update(payload)
    .digest("hex");

  const expectedBuf = Buffer.from(expected, "utf8");
  const receivedBuf = Buffer.from(receivedSignature.trim(), "utf8");
  if (expectedBuf.length !== receivedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, receivedBuf);
}

function getFirebaseAdminApp(env: NodeJS.ProcessEnv) {
  if (getApps().length > 0) {
    return getApps()[0];
  }

  const serviceAccountJson = env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (serviceAccountJson) {
    const parsed = JSON.parse(serviceAccountJson);
    return initializeApp({
      credential: cert(parsed),
      projectId: parsed.project_id || env.FIREBASE_PROJECT_ID || firebaseConfig.projectId,
    });
  }

  return initializeApp({
    projectId: env.FIREBASE_PROJECT_ID || firebaseConfig.projectId,
  });
}

function getDefaultAuth(env: NodeJS.ProcessEnv): AuthVerifierLike {
  const app = getFirebaseAdminApp(env);
  return getAuth(app);
}

function getDefaultDb(env: NodeJS.ProcessEnv): FirestoreLike {
  const app = getFirebaseAdminApp(env);
  const databaseId = env.FIREBASE_DATABASE_ID || firebaseConfig.firestoreDatabaseId;
  const firestore = databaseId ? getFirestore(app, databaseId) : getFirestore(app);
  return firestore as unknown as FirestoreLike;
}

function extractBearerToken(authorizationHeader: string | string[] | undefined): string | null {
  const headerValue = Array.isArray(authorizationHeader)
    ? authorizationHeader[0]
    : authorizationHeader;
  if (!headerValue || typeof headerValue !== "string") {
    return null;
  }
  const match = /^Bearer\s+(.+)$/i.exec(headerValue.trim());
  return match ? match[1].trim() : null;
}

async function authenticateMerchant(
  authorizationHeader: string | string[] | undefined,
  auth: AuthVerifierLike,
  db: FirestoreLike,
): Promise<{ uid: string; storeId: string } | PaymentHandlerResult> {
  const token = extractBearerToken(authorizationHeader);
  if (!token) {
    return {
      status: 401,
      body: { error: "Authentication required. Missing Bearer token." },
    };
  }

  let uid: string;
  try {
    const decoded = await auth.verifyIdToken(token);
    uid = decoded.uid;
  } catch {
    return {
      status: 401,
      body: { error: "Invalid or expired Firebase ID token." },
    };
  }

  const merchantSnap = await db.doc(`merchants/${uid}`).get();
  const storeId = merchantSnap.exists ? merchantSnap.data()?.storeId : undefined;
  if (!storeId || typeof storeId !== "string") {
    return {
      status: 404,
      body: { error: "Merchant store not found for authenticated user." },
    };
  }

  const storeSnap = await db.doc(`stores/${storeId}`).get();
  if (!storeSnap.exists || storeSnap.data()?.ownerUid !== uid) {
    return {
      status: 403,
      body: { error: "Authenticated user does not own the resolved store." },
    };
  }

  return { uid, storeId };
}

function getRazorpayCredentials(env: NodeJS.ProcessEnv): { keyId: string; keySecret: string } | null {
  const keyId = env.RAZORPAY_KEY_ID?.trim();
  const keySecret = env.RAZORPAY_KEY_SECRET?.trim();
  if (!keyId || !keySecret) {
    return null;
  }
  return { keyId, keySecret };
}

async function persistCapturedPaymentIdempotently(params: {
  db: FirestoreLike;
  storeId: string;
  uid: string;
  orderId: string;
  paymentId: string;
  planId: PlanId;
  amountPaise: number;
  currency: string;
  source: "verify-payment" | "webhook";
  now: Date;
}): Promise<{ alreadyProcessed: boolean; subscription: SubscriptionRecord }> {
  const plan = PLAN_CATALOG[params.planId];
  const paymentRef = params.db.doc(`stores/${params.storeId}/payments/${params.orderId}`);
  const storeRef = params.db.doc(`stores/${params.storeId}`);

  return params.db.runTransaction(async (tx) => {
    const [paymentSnap, storeSnap] = await Promise.all([
      tx.get(paymentRef),
      tx.get(storeRef),
    ]);

    const existingPayment = paymentSnap.exists ? paymentSnap.data() : undefined;
    const existingStore = storeSnap.exists ? storeSnap.data() : undefined;

    if (existingPayment?.status === "captured") {
      return {
        alreadyProcessed: true,
        subscription: existingStore?.subscription as SubscriptionRecord,
      };
    }

    const nowIso = params.now.toISOString();
    const existingEndMs = existingStore?.subscription?.currentPeriodEnd
      ? Date.parse(existingStore.subscription.currentPeriodEnd)
      : NaN;
    const baseMs =
      !Number.isNaN(existingEndMs) && existingEndMs > params.now.getTime()
        ? existingEndMs
        : params.now.getTime();
    const periodEnd = new Date(baseMs + plan.durationDays * 24 * 60 * 60 * 1000);

    const subscription: SubscriptionRecord = {
      planId: params.planId,
      planName: plan.name,
      status: "active",
      orderId: params.orderId,
      paymentId: params.paymentId,
      activatedAt: existingStore?.subscription?.activatedAt || nowIso,
      currentPeriodEnd: periodEnd.toISOString(),
      updatedAt: nowIso,
    };

    tx.set(
      paymentRef,
      {
        orderId: params.orderId,
        paymentId: params.paymentId,
        storeId: params.storeId,
        uid: params.uid,
        planId: params.planId,
        planName: plan.name,
        amount: params.amountPaise,
        currency: params.currency,
        status: "captured",
        source: params.source,
        verifiedAt: nowIso,
        updatedAt: nowIso,
      },
      { merge: true },
    );

    tx.set(
      storeRef,
      {
        subscription,
      },
      { merge: true },
    );

    return {
      alreadyProcessed: false,
      subscription,
    };
  });
}

export async function handleCreateOrder(
  input: {
    authorization?: string | string[];
    body: Record<string, unknown>;
  },
  deps: PaymentServiceDeps = {},
): Promise<PaymentHandlerResult> {
  const env = deps.env || process.env;
  const creds = getRazorpayCredentials(env);
  if (!creds) {
    return {
      status: 500,
      body: { error: "Razorpay credentials are not configured on the server." },
    };
  }

  const auth = deps.auth || getDefaultAuth(env);
  const db = deps.db || getDefaultDb(env);

  const merchantResult = await authenticateMerchant(input.authorization, auth, db);
  if ("status" in merchantResult) {
    return merchantResult;
  }

  const { planId } = input.body || {};
  if (!isValidPlanId(planId)) {
    return {
      status: 400,
      body: {
        error: "Invalid or missing planId. Allowed plans: merchant_pro, growth_supply.",
      },
    };
  }

  const plan = PLAN_CATALOG[planId];
  const now = deps.now ? deps.now() : new Date();

  try {
    const razorpay = deps.createRazorpayClient
      ? deps.createRazorpayClient(creds.keyId, creds.keySecret)
      : (new Razorpay({
          key_id: creds.keyId,
          key_secret: creds.keySecret,
        }) as unknown as RazorpayClientLike);

    const receipt = `sub_${merchantResult.storeId.slice(0, 12)}_${now.getTime()}`;
    const order = await razorpay.orders.create({
      amount: plan.amountPaise,
      currency: plan.currency,
      receipt,
      notes: {
        storeId: merchantResult.storeId,
        uid: merchantResult.uid,
        planId: plan.id,
      },
    });

    await db.doc(`stores/${merchantResult.storeId}/payments/${order.id}`).set(
      {
        orderId: order.id,
        storeId: merchantResult.storeId,
        uid: merchantResult.uid,
        planId: plan.id,
        planName: plan.name,
        amount: plan.amountPaise,
        currency: plan.currency,
        status: "created",
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      },
      { merge: true },
    );

    return {
      status: 200,
      body: {
        order_id: order.id,
        amount: Number(order.amount),
        currency: order.currency,
        planId: plan.id,
        planName: plan.name,
        key_id: creds.keyId,
      },
    };
  } catch (error) {
    console.error("Razorpay create-order error:", error);
    return {
      status: 500,
      body: { error: "Failed to create Razorpay order." },
    };
  }
}

export async function handleVerifyPayment(
  input: {
    authorization?: string | string[];
    body: Record<string, unknown>;
  },
  deps: PaymentServiceDeps = {},
): Promise<PaymentHandlerResult> {
  const env = deps.env || process.env;
  const creds = getRazorpayCredentials(env);
  if (!creds) {
    return {
      status: 500,
      body: { error: "Razorpay credentials are not configured on the server." },
    };
  }

  const auth = deps.auth || getDefaultAuth(env);
  const db = deps.db || getDefaultDb(env);

  const merchantResult = await authenticateMerchant(input.authorization, auth, db);
  if ("status" in merchantResult) {
    return merchantResult;
  }

  const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = input.body || {};
  if (
    typeof razorpay_order_id !== "string" ||
    !razorpay_order_id.trim() ||
    typeof razorpay_payment_id !== "string" ||
    !razorpay_payment_id.trim() ||
    typeof razorpay_signature !== "string" ||
    !razorpay_signature.trim()
  ) {
    return {
      status: 400,
      body: { success: false, error: "Missing required payment verification fields." },
    };
  }

  const payload = `${razorpay_order_id}|${razorpay_payment_id}`;
  if (!verifyHmacSignature(payload, razorpay_signature, creds.keySecret)) {
    return {
      status: 400,
      body: { success: false, error: "Invalid payment signature." },
    };
  }

  try {
    const existingPaymentSnap = await db
      .doc(`stores/${merchantResult.storeId}/payments/${razorpay_order_id}`)
      .get();

    let planId: PlanId | null = null;
    if (existingPaymentSnap.exists && isValidPlanId(existingPaymentSnap.data()?.planId)) {
      planId = existingPaymentSnap.data()?.planId as PlanId;
    } else if (isValidPlanId(input.body?.planId)) {
      // Fallback only if order record wasn't pre-written, verify against Razorpay order notes if available
      planId = input.body.planId as PlanId;
    }

    if (!planId) {
      return {
        status: 400,
        body: { success: false, error: "Unable to resolve subscription plan for order." },
      };
    }

    const plan = PLAN_CATALOG[planId];
    const now = deps.now ? deps.now() : new Date();

    const result = await persistCapturedPaymentIdempotently({
      db,
      storeId: merchantResult.storeId,
      uid: merchantResult.uid,
      orderId: razorpay_order_id,
      paymentId: razorpay_payment_id,
      planId,
      amountPaise: plan.amountPaise,
      currency: plan.currency,
      source: "verify-payment",
      now,
    });

    return {
      status: 200,
      body: {
        success: true,
        alreadyProcessed: result.alreadyProcessed,
        subscription: result.subscription,
        message: "Payment verified and subscription activated.",
      },
    };
  } catch (error) {
    console.error("Razorpay verify-payment error:", error);
    return {
      status: 500,
      body: { success: false, error: "Payment verification failed." },
    };
  }
}

export async function handleRazorpayWebhook(
  input: {
    rawBody: string | Buffer;
    signature: string | string[] | undefined;
  },
  deps: PaymentServiceDeps = {},
): Promise<PaymentHandlerResult> {
  const env = deps.env || process.env;
  const webhookSecret = env.RAZORPAY_WEBHOOK_SECRET?.trim();
  if (!webhookSecret) {
    return {
      status: 500,
      body: { error: "Razorpay webhook secret is not configured on the server." },
    };
  }

  const signatureHeader = Array.isArray(input.signature)
    ? input.signature[0]
    : input.signature;

  if (!verifyHmacSignature(input.rawBody, signatureHeader, webhookSecret)) {
    return {
      status: 400,
      body: { error: "Invalid webhook signature." },
    };
  }

  let eventPayload: any;
  try {
    const rawStr = Buffer.isBuffer(input.rawBody)
      ? input.rawBody.toString("utf8")
      : input.rawBody;
    eventPayload = JSON.parse(rawStr);
  } catch {
    return {
      status: 400,
      body: { error: "Invalid JSON webhook payload." },
    };
  }

  const eventType = eventPayload?.event;
  if (eventType !== "payment.captured" && eventType !== "order.paid") {
    return {
      status: 200,
      body: { received: true, ignored: true, event: eventType || "unknown" },
    };
  }

  const paymentEntity = eventPayload?.payload?.payment?.entity;
  const orderEntity = eventPayload?.payload?.order?.entity;

  const orderId = paymentEntity?.order_id || orderEntity?.id;
  const paymentId = paymentEntity?.id || `webhook_${orderId}`;
  const notes = paymentEntity?.notes || orderEntity?.notes || {};
  const storeId = typeof notes.storeId === "string" ? notes.storeId.trim() : "";
  const uid = typeof notes.uid === "string" ? notes.uid.trim() : "";
  const planId = notes.planId;

  if (!orderId || !storeId || !isValidPlanId(planId)) {
    return {
      status: 400,
      body: { error: "Webhook event missing order_id, storeId, or valid planId metadata." },
    };
  }

  const plan = PLAN_CATALOG[planId];
  const amountPaise =
    typeof paymentEntity?.amount === "number" ? paymentEntity.amount : plan.amountPaise;
  if (amountPaise < plan.amountPaise) {
    return {
      status: 400,
      body: { error: "Captured payment amount is below the server plan price." },
    };
  }

  const db = deps.db || getDefaultDb(env);
  const now = deps.now ? deps.now() : new Date();

  try {
    const result = await persistCapturedPaymentIdempotently({
      db,
      storeId,
      uid,
      orderId,
      paymentId,
      planId,
      amountPaise: plan.amountPaise,
      currency: paymentEntity?.currency || plan.currency,
      source: "webhook",
      now,
    });

    return {
      status: 200,
      body: {
        received: true,
        alreadyProcessed: result.alreadyProcessed,
        subscription: result.subscription,
      },
    };
  } catch (error) {
    console.error("Razorpay webhook processing error:", error);
    return {
      status: 500,
      body: { error: "Failed to process Razorpay webhook." },
    };
  }
}
