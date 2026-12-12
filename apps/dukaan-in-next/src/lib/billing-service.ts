import crypto from 'crypto';
import type { Firestore } from 'firebase-admin/firestore';
import {
  computePaidTillDate,
  getPlanById,
  normalizePlanId,
  type CanonicalPlanId as PlanId,
} from '@/lib/plans';
import {
  applyMetricsDeltaInTransaction,
  computeShopMetricsDelta,
  normalizeMrr,
} from '@/lib/metrics';

export function timingSafeHexEqual(expectedHex: string, providedHex: string): boolean {
  if (!expectedHex || !providedHex || expectedHex.length !== providedHex.length) {
    return false;
  }
  try {
    const a = Buffer.from(expectedHex, 'hex');
    const b = Buffer.from(providedHex, 'hex');
    if (a.length !== b.length || a.length === 0) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export function computeRazorpayCheckoutSignature(
  orderId: string,
  paymentId: string,
  secret: string
): string {
  return crypto
    .createHmac('sha256', secret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');
}

export function computeRazorpayWebhookSignature(
  rawBody: string,
  secret: string
): string {
  return crypto
    .createHmac('sha256', secret)
    .update(rawBody)
    .digest('hex');
}

export interface ProvisionShopOrderResult {
  ok: true;
  alreadyProcessed: boolean;
  orderId: string;
  planId: PlanId;
  planName: string;
  shopId: string;
  shopName: string;
  shopOwnerPhone: string;
  paidTill: Date;
  receipt: string;
  amountInr: number;
}

export interface ProvisionShopOrderError {
  ok: false;
  status: number;
  error: string;
}

export async function provisionShopOrderAtomically(
  firestore: Firestore,
  params: {
    razorpayOrderId: string;
    razorpayPaymentId: string;
    expectedUserId?: string;
    now?: Date;
  }
): Promise<ProvisionShopOrderResult | ProvisionShopOrderError> {
  const now = params.now ?? new Date();

  // Resolve order doc reference (canonical orders use razorpayOrderId as doc ID; fallback to query for legacy docs)
  let orderRef = firestore.collection('orders').doc(params.razorpayOrderId);
  const directSnap = await orderRef.get();
  if (!directSnap.exists) {
    const querySnap = await firestore
      .collection('orders')
      .where('razorpayOrderId', '==', params.razorpayOrderId)
      .limit(1)
      .get();
    if (querySnap.empty) {
      return {
        ok: false,
        status: 404,
        error: `Order not found for razorpayOrderId: ${params.razorpayOrderId}`,
      };
    }
    orderRef = querySnap.docs[0].ref;
  }

  return firestore.runTransaction(async (transaction) => {
    const orderDoc = await transaction.get(orderRef);
    if (!orderDoc.exists) {
      return {
        ok: false as const,
        status: 404,
        error: `Order not found for razorpayOrderId: ${params.razorpayOrderId}`,
      };
    }

    const orderData = orderDoc.data() as {
      shopId?: string;
      userId?: string;
      planId?: string;
      plan?: string;
      amount?: number;
      status?: string;
      receipt?: string;
      paidTill?: Date | { toDate?: () => Date } | string;
    };

    if (params.expectedUserId && orderData.userId !== params.expectedUserId) {
      return {
        ok: false as const,
        status: 403,
        error: 'Forbidden: order does not belong to authenticated user',
      };
    }

    const shopId = orderData.shopId;
    if (!shopId) {
      return {
        ok: false as const,
        status: 400,
        error: 'Order is missing shopId',
      };
    }

    const shopRef = firestore.collection('shops').doc(shopId);
    const metricsRef = firestore.collection('metrics').doc('global');
    const [shopDoc, metricsSnap] = await Promise.all([
      transaction.get(shopRef),
      transaction.get(metricsRef),
    ]);
    if (!shopDoc.exists) {
      return {
        ok: false as const,
        status: 404,
        error: `Shop with ID ${shopId} not found.`,
      };
    }

    const shopData = shopDoc.data() || {};
    const canonicalPlanId = normalizePlanId(orderData.planId || orderData.plan);
    const plan = getPlanById(canonicalPlanId);
    const verifiedMrr = normalizeMrr(
      typeof orderData.amount === 'number' &&
        Number.isFinite(orderData.amount) &&
        orderData.amount >= 0
        ? orderData.amount
        : plan.monthlyPriceInr
    );

    if (orderData.status === 'paid') {
      const existingPaidTill = orderData.paidTill ?? shopData.paid_till;
      const existingDate =
        existingPaidTill && typeof (existingPaidTill as any).toDate === 'function'
          ? (existingPaidTill as any).toDate()
          : existingPaidTill
            ? new Date(existingPaidTill as string | Date)
            : computePaidTillDate(now);

      return {
        ok: true as const,
        alreadyProcessed: true,
        orderId: params.razorpayOrderId,
        planId: canonicalPlanId,
        planName: plan.name,
        shopId,
        shopName: shopData.name || '',
        shopOwnerPhone: shopData.phone || '',
        paidTill: existingDate,
        receipt: orderData.receipt || params.razorpayOrderId,
        amountInr: verifiedMrr,
      };
    }

    const newExpiryDate = computePaidTillDate(now);
    const metricsDelta = computeShopMetricsDelta(
      { status: shopData.status, mrr: shopData.mrr },
      { status: 'active', mrr: verifiedMrr }
    );

    transaction.update(orderRef, {
      status: 'paid',
      paidAt: now,
      paidTill: newExpiryDate,
      razorpayPaymentId: params.razorpayPaymentId,
    });

    transaction.update(shopRef, {
      status: 'active',
      plan: canonicalPlanId,
      mrr: verifiedMrr,
      paid_till: newExpiryDate,
      updated_at: now,
    });

    applyMetricsDeltaInTransaction(
      transaction,
      metricsRef,
      metricsSnap,
      metricsDelta,
      { status: 'active', mrr: verifiedMrr }
    );

    return {
      ok: true as const,
      alreadyProcessed: false,
      orderId: params.razorpayOrderId,
      planId: canonicalPlanId,
      planName: plan.name,
      shopId,
      shopName: shopData.name || '',
      shopOwnerPhone: shopData.phone || '',
      paidTill: newExpiryDate,
      receipt: orderData.receipt || params.razorpayOrderId,
      amountInr: verifiedMrr,
    };
  });
}
