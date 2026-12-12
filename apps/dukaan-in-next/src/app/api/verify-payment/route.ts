
import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { adminDb } from '@/lib/firebase-admin';
import { addMonths, format } from 'date-fns';
import { sendWhatsAppMessage } from '@/lib/services/whatsapp';
import { getPlanById } from '@/lib/plans';
import {
  applyMetricsDeltaInTransaction,
  computeShopMetricsDelta,
  normalizeMrr,
} from '@/lib/metrics';
import { signInternalRequest, timingSafeEqualHex } from '@/lib/internal-auth';

export const dynamic = 'force-dynamic';

async function notifyAiServiceSubscriptionSync(
  shopId: string,
  planTier: string,
  monthlyFee: number,
  expiresAt: Date
): Promise<void> {
  const aiServiceUrl = process.env.AI_SERVICE_URL?.replace(/\/+$/, '');
  const internalSecret = process.env.INTERNAL_SYNC_SECRET;
  if (!aiServiceUrl || !internalSecret) {
    return;
  }

  const path = `/api/v1/core-brain/subscription/${encodeURIComponent(shopId)}/upgrade`;
  const body = JSON.stringify({
    target_tier: planTier,
    status: 'active',
    monthly_fee: monthlyFee,
    expires_at: expiresAt.toISOString(),
  });
  const { timestamp, signature } = signInternalRequest(internalSecret, 'POST', path, body);

  try {
    await fetch(`${aiServiceUrl}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-internal-timestamp': timestamp,
        'x-internal-signature': signature,
      },
      body,
    });
  } catch (err) {
    console.warn('[/api/verify-payment] Best-effort AI service subscription sync failed:', err);
  }
}

export async function POST(request: NextRequest) {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!secret) {
    return NextResponse.json({ message: 'Webhook secret not configured' }, { status: 503 });
  }

  const signature = request.headers.get('x-razorpay-signature');

  if (!signature) {
    return NextResponse.json({ message: 'Signature missing' }, { status: 400 });
  }

  const rawBody = await request.text();

  try {
    const expectedSignature = crypto
      .createHmac('sha256', secret)
      .update(rawBody)
      .digest('hex');

    if (!timingSafeEqualHex(expectedSignature, signature)) {
      return NextResponse.json({ message: 'Invalid signature' }, { status: 400 });
    }

    const event = JSON.parse(rawBody);

    if (event.event === 'payment.captured') {
      const payment = event.payload.payment.entity;
      const razorpayOrderId = payment.order_id;
      const { shopId, plan } = payment.notes ?? {};

      if (!shopId) {
        throw new Error('shopId not found in payment notes');
      }

      const firestore = adminDb;
      let shopOwnerPhone = '';
      let shopName = '';
      let alreadyProcessed = false;
      let syncedPlanId = 'free';
      let syncedMrr = 0;
      const newExpiryDate = addMonths(new Date(), 1);

      await firestore.runTransaction(async (transaction) => {
        const orderQueryRef = firestore
          .collection('orders')
          .where('razorpayOrderId', '==', razorpayOrderId)
          .limit(1);
        const orderQuery = await transaction.get(orderQueryRef);

        if (orderQuery.empty) {
          throw new Error(`Order not found for razorpayOrderId: ${razorpayOrderId}`);
        }

        const orderDoc = orderQuery.docs[0];
        const orderData = orderDoc.data();
        if (orderData.status === 'paid') {
          alreadyProcessed = true;
          return;
        }

        const shopRef = firestore.collection('shops').doc(shopId);
        const metricsRef = firestore.collection('metrics').doc('global');

        const [shopDoc, metricsSnap] = await Promise.all([
          transaction.get(shopRef),
          transaction.get(metricsRef),
        ]);

        if (!shopDoc.exists) {
          throw new Error(`Shop with ID ${shopId} not found.`);
        }

        const shopData = shopDoc.data() ?? {};
        shopOwnerPhone = shopData.phone || '';
        shopName = shopData.name || '';

        const canonicalPlan = getPlanById(orderData.plan ?? plan);
        const verifiedMrr =
          typeof orderData.amount === 'number' &&
          Number.isFinite(orderData.amount) &&
          orderData.amount >= 0
            ? orderData.amount
            : canonicalPlan.monthlyFeeInr;

        syncedPlanId = canonicalPlan.id;
        syncedMrr = normalizeMrr(verifiedMrr);

        const metricsDelta = computeShopMetricsDelta(
          { status: shopData.status, mrr: shopData.mrr },
          { status: 'active', mrr: syncedMrr }
        );

        transaction.update(orderDoc.ref, {
          status: 'paid',
          paidAt: new Date(),
          razorpayPaymentId: payment.id,
        });

        transaction.update(shopRef, {
          status: 'active',
          plan: syncedPlanId,
          mrr: syncedMrr,
          paid_till: newExpiryDate,
          updated_at: new Date(),
        });

        applyMetricsDeltaInTransaction(
          transaction,
          metricsRef,
          metricsSnap,
          metricsDelta,
          { status: 'active', mrr: syncedMrr }
        );
      });

      if (!alreadyProcessed) {
        await notifyAiServiceSubscriptionSync(shopId, syncedPlanId, syncedMrr, newExpiryDate);

        if (shopOwnerPhone) {
          const formattedExpiry = format(newExpiryDate, 'dd MMMM yyyy');
          const confirmationMessage = `Namaste ${shopName || ''} 🎉\n\n₹${payment.amount / 100} payment received successfully.\nDukaanMitra active till ${formattedExpiry}.`;
          await sendWhatsAppMessage(shopOwnerPhone, confirmationMessage);
        }
      }
    }

    return NextResponse.json({ status: 'ok' }, { status: 200 });
    
  } catch (error: any) {
    console.error('[/api/verify-payment] Error:', error);
    return NextResponse.json({ message: error.message || 'Webhook failed' }, { status: 500 });
  }
}
