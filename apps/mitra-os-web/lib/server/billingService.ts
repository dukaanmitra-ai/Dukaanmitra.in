import crypto from "crypto";
import Razorpay from "razorpay";
import type { Firestore } from "firebase-admin/firestore";
import {
  computePaidTillDate,
  getPaidPlanById,
  getPlanById,
  type PaidPlanId,
} from "../plans";
import { getAdminDb, verifyFirebaseIdToken } from "./firebaseAdmin";

export interface BillingHttpResult {
  status: number;
  body: Record<string, unknown>;
}

export interface VerifiedUser {
  uid: string;
  email?: string;
  name?: string;
  phone_number?: string;
}

export interface RazorpayOrderCreator {
  orders: {
    create: (options: {
      amount: number;
      currency: string;
      receipt: string;
      notes?: Record<string, string>;
    }) => Promise<{
      id: string;
      amount: number | string;
      currency: string;
      receipt?: string;
    }>;
  };
}

export interface BillingDependencies {
  db?: Firestore;
  razorpay?: RazorpayOrderCreator;
  verifyToken?: (authHeader?: string | string[]) => Promise<VerifiedUser | null>;
  razorpayKeySecret?: string;
  razorpayWebhookSecret?: string;
  now?: () => Date;
}

export function timingSafeHexEqual(expectedHex: string, providedHex: string): boolean {
  if (!expectedHex || !providedHex) return false;
  if (expectedHex.length !== providedHex.length) return false;
  try {
    const a = Buffer.from(expectedHex, "hex");
    const b = Buffer.from(providedHex, "hex");
    if (a.length !== b.length || a.length === 0) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export function computeCheckoutSignature(
  orderId: string,
  paymentId: string,
  secret: string
): string {
  return crypto
    .createHmac("sha256", secret)
    .update(`${orderId}|${paymentId}`)
    .digest("hex");
}

export function computeWebhookSignature(rawBody: string, secret: string): string {
  return crypto
    .createHmac("sha256", secret)
    .update(rawBody)
    .digest("hex");
}

function getDefaultRazorpay(): RazorpayOrderCreator {
  const keyId = process.env.RAZORPAY_KEY_ID || "";
  const keySecret = process.env.RAZORPAY_KEY_SECRET || "";
  if (!keyId || !keySecret) {
    throw new Error("Razorpay server credentials are not configured");
  }
  return new Razorpay({
    key_id: keyId,
    key_secret: keySecret,
  });
}

async function resolveOwnedStoreId(
  db: Firestore,
  userId: string,
  requestedStoreId?: string
): Promise<{ storeId: string } | { errorStatus: number; errorMessage: string }> {
  if (requestedStoreId && typeof requestedStoreId === "string") {
    const storeSnap = await db.collection("stores").doc(requestedStoreId).get();
    if (!storeSnap.exists) {
      return { errorStatus: 404, errorMessage: "Store not found" };
    }
    const storeData = storeSnap.data();
    if (storeData?.ownerUid !== userId) {
      return { errorStatus: 403, errorMessage: "Forbidden: store does not belong to authenticated merchant" };
    }
    return { storeId: requestedStoreId };
  }

  const merchantSnap = await db.collection("merchants").doc(userId).get();
  const mappedStoreId = merchantSnap.exists ? merchantSnap.data()?.storeId : null;
  if (typeof mappedStoreId === "string" && mappedStoreId.length > 0) {
    const storeSnap = await db.collection("stores").doc(mappedStoreId).get();
    if (storeSnap.exists && storeSnap.data()?.ownerUid === userId) {
      return { storeId: mappedStoreId };
    }
  }

  const ownedStores = await db
    .collection("stores")
    .where("ownerUid", "==", userId)
    .limit(1)
    .get();
  if (!ownedStores.empty) {
    return { storeId: ownedStores.docs[0].id };
  }

  return { errorStatus: 404, errorMessage: "No store found for authenticated merchant" };
}

export async function createAuthenticatedOrder(
  params: {
    authorizationHeader?: string | string[];
    body: {
      planId?: unknown;
      storeId?: unknown;
      amount?: unknown; // Explicitly ignored; server always uses canonical catalog price
    };
  },
  deps: BillingDependencies = {}
): Promise<BillingHttpResult> {
  const verifyToken = deps.verifyToken ?? verifyFirebaseIdToken;
  const user = await verifyToken(params.authorizationHeader);
  if (!user) {
    return {
      status: 401,
      body: { error: "Unauthorized: valid Firebase ID token is required" },
    };
  }

  const plan = getPaidPlanById(params.body?.planId);
  if (!plan) {
    return {
      status: 400,
      body: {
        error: "Invalid planId: must be a canonical paid plan (merchant_pro or growth_supply)",
      },
    };
  }

  const db = deps.db ?? getAdminDb();
  const requestedStoreId =
    typeof params.body?.storeId === "string" ? params.body.storeId : undefined;
  const storeResolution = await resolveOwnedStoreId(db, user.uid, requestedStoreId);
  if ("errorStatus" in storeResolution) {
    return {
      status: storeResolution.errorStatus,
      body: { error: storeResolution.errorMessage },
    };
  }

  const { storeId } = storeResolution;
  const now = deps.now ? deps.now() : new Date();
  const receipt = `rcpt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

  try {
    const razorpay = deps.razorpay ?? getDefaultRazorpay();
    const order = await razorpay.orders.create({
      amount: plan.monthlyPricePaise,
      currency: "INR",
      receipt,
      notes: {
        planId: plan.id,
        userId: user.uid,
        storeId,
      },
    });

    await db.collection("orders").doc(order.id).set({
      orderId: order.id,
      razorpayOrderId: order.id,
      planId: plan.id,
      planName: plan.name,
      amount: plan.monthlyPriceInr,
      amountPaise: plan.monthlyPricePaise,
      currency: "INR",
      userId: user.uid,
      storeId,
      receipt,
      status: "created",
      createdAt: now,
    });

    return {
      status: 200,
      body: {
        order_id: order.id,
        orderId: order.id,
        planId: plan.id,
        planName: plan.name,
        amount: plan.monthlyPricePaise,
        amountInr: plan.monthlyPriceInr,
        currency: order.currency || "INR",
        receipt,
        storeId,
      },
    };
  } catch (error) {
    console.error("Razorpay create-order error:", error);
    return {
      status: 500,
      body: { error: "Failed to create payment order" },
    };
  }
}

export async function provisionOrderAtomically(
  db: Firestore,
  params: {
    razorpayOrderId: string;
    razorpayPaymentId: string;
    expectedUserId?: string;
    now?: Date;
  }
): Promise<
  | {
      ok: true;
      alreadyProcessed: boolean;
      orderId: string;
      planId: PaidPlanId;
      planName: string;
      storeId: string;
      paidTill: string;
      receipt: string;
    }
  | { ok: false; status: number; error: string }
> {
  const now = params.now ?? new Date();
  const orderRef = db.collection("orders").doc(params.razorpayOrderId);

  return db.runTransaction(async (transaction) => {
    const orderSnap = await transaction.get(orderRef);
    if (!orderSnap.exists) {
      return {
        ok: false as const,
        status: 404,
        error: `Order not found: ${params.razorpayOrderId}`,
      };
    }

    const orderData = orderSnap.data() as {
      orderId?: string;
      planId: PaidPlanId;
      storeId: string;
      userId: string;
      status: string;
      receipt?: string;
      paidTill?: Date | { toDate?: () => Date } | string;
    };

    if (params.expectedUserId && orderData.userId !== params.expectedUserId) {
      return {
        ok: false as const,
        status: 403,
        error: "Forbidden: order does not belong to authenticated merchant",
      };
    }

    const plan = getPlanById(orderData.planId);
    const storeRef = db.collection("stores").doc(orderData.storeId);
    const storeSnap = await transaction.get(storeRef);

    if (!storeSnap.exists) {
      return {
        ok: false as const,
        status: 404,
        error: `Store not found: ${orderData.storeId}`,
      };
    }

    if (orderData.status === "paid") {
      const existingPaidTill =
        orderData.paidTill ?? storeSnap.data()?.paid_till;
      const existingDate =
        existingPaidTill && typeof (existingPaidTill as any).toDate === "function"
          ? (existingPaidTill as any).toDate()
          : existingPaidTill
            ? new Date(existingPaidTill as string | Date)
            : computePaidTillDate(now);

      return {
        ok: true as const,
        alreadyProcessed: true,
        orderId: params.razorpayOrderId,
        planId: orderData.planId,
        planName: plan.name,
        storeId: orderData.storeId,
        paidTill: existingDate.toISOString(),
        receipt: orderData.receipt || params.razorpayOrderId,
      };
    }

    const paidTillDate = computePaidTillDate(now);

    transaction.update(orderRef, {
      status: "paid",
      razorpayPaymentId: params.razorpayPaymentId,
      paidAt: now,
      paidTill: paidTillDate,
    });

    transaction.update(storeRef, {
      plan: orderData.planId,
      status: "active",
      paid_till: paidTillDate,
      updatedAt: now,
    });

    return {
      ok: true as const,
      alreadyProcessed: false,
      orderId: params.razorpayOrderId,
      planId: orderData.planId,
      planName: plan.name,
      storeId: orderData.storeId,
      paidTill: paidTillDate.toISOString(),
      receipt: orderData.receipt || params.razorpayOrderId,
    };
  });
}

export async function verifyAndProvisionPayment(
  params: {
    authorizationHeader?: string | string[];
    body: {
      razorpay_order_id?: unknown;
      razorpay_payment_id?: unknown;
      razorpay_signature?: unknown;
    };
  },
  deps: BillingDependencies = {}
): Promise<BillingHttpResult> {
  const verifyToken = deps.verifyToken ?? verifyFirebaseIdToken;
  const user = await verifyToken(params.authorizationHeader);
  if (!user) {
    return {
      status: 401,
      body: { success: false, error: "Unauthorized: valid Firebase ID token is required" },
    };
  }

  const { razorpay_order_id, razorpay_payment_id, razorpay_signature } =
    params.body || {};

  if (
    typeof razorpay_order_id !== "string" ||
    typeof razorpay_payment_id !== "string" ||
    typeof razorpay_signature !== "string" ||
    !razorpay_order_id ||
    !razorpay_payment_id ||
    !razorpay_signature
  ) {
    return {
      status: 400,
      body: { success: false, error: "Missing required payment verification fields" },
    };
  }

  const secret = deps.razorpayKeySecret ?? process.env.RAZORPAY_KEY_SECRET ?? "";
  if (!secret) {
    return {
      status: 500,
      body: { success: false, error: "Razorpay key secret is not configured" },
    };
  }

  const expectedSignature = computeCheckoutSignature(
    razorpay_order_id,
    razorpay_payment_id,
    secret
  );

  if (!timingSafeHexEqual(expectedSignature, razorpay_signature)) {
    return {
      status: 400,
      body: { success: false, error: "Invalid payment signature" },
    };
  }

  try {
    const db = deps.db ?? getAdminDb();
    const result = await provisionOrderAtomically(db, {
      razorpayOrderId: razorpay_order_id,
      razorpayPaymentId: razorpay_payment_id,
      expectedUserId: user.uid,
      now: deps.now ? deps.now() : new Date(),
    });

    if (!result.ok) {
      return {
        status: result.status,
        body: { success: false, error: result.error },
      };
    }

    return {
      status: 200,
      body: {
        success: true,
        message: result.alreadyProcessed
          ? "Payment already verified and plan active"
          : "Payment verified and plan activated",
        alreadyProcessed: result.alreadyProcessed,
        orderId: result.orderId,
        planId: result.planId,
        planName: result.planName,
        storeId: result.storeId,
        status: "active",
        paid_till: result.paidTill,
        receipt: result.receipt,
      },
    };
  } catch (error) {
    console.error("Razorpay verify-payment error:", error);
    return {
      status: 500,
      body: { success: false, error: "Verification and provisioning failed" },
    };
  }
}

export async function handleRazorpayWebhook(
  params: {
    rawBody: string;
    signatureHeader?: string | string[];
  },
  deps: BillingDependencies = {}
): Promise<BillingHttpResult> {
  const signature = Array.isArray(params.signatureHeader)
    ? params.signatureHeader[0]
    : params.signatureHeader;

  if (!signature) {
    return {
      status: 400,
      body: { error: "Missing x-razorpay-signature header" },
    };
  }

  const webhookSecret =
    deps.razorpayWebhookSecret ?? process.env.RAZORPAY_WEBHOOK_SECRET ?? "";
  if (!webhookSecret) {
    return {
      status: 500,
      body: { error: "RAZORPAY_WEBHOOK_SECRET is not configured" },
    };
  }

  const expectedSignature = computeWebhookSignature(
    params.rawBody,
    webhookSecret
  );
  if (!timingSafeHexEqual(expectedSignature, signature)) {
    return {
      status: 400,
      body: { error: "Invalid webhook signature" },
    };
  }

  let event: any;
  try {
    event = JSON.parse(params.rawBody);
  } catch {
    return {
      status: 400,
      body: { error: "Invalid JSON payload" },
    };
  }

  if (event?.event !== "payment.captured") {
    return {
      status: 200,
      body: { status: "ignored", event: event?.event || "unknown" },
    };
  }

  const payment = event?.payload?.payment?.entity;
  const razorpayOrderId = payment?.order_id;
  const razorpayPaymentId = payment?.id;

  if (!razorpayOrderId || !razorpayPaymentId) {
    return {
      status: 400,
      body: { error: "Missing order_id or payment id in webhook payload" },
    };
  }

  try {
    const db = deps.db ?? getAdminDb();
    const result = await provisionOrderAtomically(db, {
      razorpayOrderId,
      razorpayPaymentId,
      now: deps.now ? deps.now() : new Date(),
    });

    if (!result.ok) {
      return {
        status: result.status,
        body: { error: result.error },
      };
    }

    return {
      status: 200,
      body: {
        status: "ok",
        alreadyProcessed: result.alreadyProcessed,
        orderId: result.orderId,
        planId: result.planId,
        paid_till: result.paidTill,
      },
    };
  } catch (error) {
    console.error("Razorpay webhook provisioning error:", error);
    return {
      status: 500,
      body: { error: "Webhook provisioning failed" },
    };
  }
}
