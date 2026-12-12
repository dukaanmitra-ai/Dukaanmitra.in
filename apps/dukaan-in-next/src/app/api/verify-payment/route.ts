import { NextRequest, NextResponse } from 'next/server';
import { auth } from 'firebase-admin';
import { adminDb } from '@/lib/firebase-admin';
import { format } from 'date-fns';
import { sendWhatsAppMessage } from '@/lib/services/whatsapp';
import { signInternalRequest } from '@/lib/internal-auth';
import {
  computeRazorpayCheckoutSignature,
  computeRazorpayWebhookSignature,
  provisionShopOrderAtomically,
  timingSafeHexEqual,
} from '@/lib/billing-service';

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

async function notifyMerchantWhatsApp(
  phone: string,
  shopName: string,
  planName: string,
  amountInr: number,
  paidTill: Date
) {
  if (!phone) return;
  try {
    const formattedExpiry = format(paidTill, 'dd MMMM yyyy');
    const confirmationMessage = `Namaste ${shopName || ''} 🎉\n\n₹${amountInr} payment received successfully for ${planName}.\nDukaanMitra active till ${formattedExpiry}.`;
    await sendWhatsAppMessage(phone, confirmationMessage);
  } catch (err) {
    console.warn('[/api/verify-payment] WhatsApp confirmation skipped:', err);
  }
}

export async function POST(request: NextRequest) {
  const webhookSignature = request.headers.get('x-razorpay-signature');

  // Mode 1: Razorpay Webhook (payment.captured)
  if (webhookSignature) {
    const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET || '';
    if (!webhookSecret) {
      return NextResponse.json(
        { message: 'RAZORPAY_WEBHOOK_SECRET is not configured' },
        { status: 503 }
      );
    }

    const rawBody = await request.text();
    const expectedSignature = computeRazorpayWebhookSignature(
      rawBody,
      webhookSecret
    );

    if (!timingSafeHexEqual(expectedSignature, webhookSignature)) {
      return NextResponse.json({ message: 'Invalid signature' }, { status: 400 });
    }

    try {
      const event = JSON.parse(rawBody);

      if (event.event === 'payment.captured') {
        const payment = event.payload?.payment?.entity;
        const razorpayOrderId = payment?.order_id;
        const razorpayPaymentId = payment?.id;

        if (!razorpayOrderId || !razorpayPaymentId) {
          return NextResponse.json(
            { message: 'Missing order_id or payment id' },
            { status: 400 }
          );
        }

        const result = await provisionShopOrderAtomically(adminDb, {
          razorpayOrderId,
          razorpayPaymentId,
        });

        if (!result.ok) {
          return NextResponse.json(
            { message: result.error },
            { status: result.status }
          );
        }

        if (!result.alreadyProcessed) {
          await notifyAiServiceSubscriptionSync(
            result.shopId,
            result.planId,
            result.amountInr,
            result.paidTill
          );

          if (result.shopOwnerPhone) {
            await notifyMerchantWhatsApp(
              result.shopOwnerPhone,
              result.shopName,
              result.planName,
              result.amountInr,
              result.paidTill
            );
          }
        }

        return NextResponse.json(
          {
            status: 'ok',
            alreadyProcessed: result.alreadyProcessed,
            planId: result.planId,
            paid_till: result.paidTill.toISOString(),
          },
          { status: 200 }
        );
      }

      return NextResponse.json({ status: 'ok' }, { status: 200 });
    } catch (error: any) {
      console.error('[/api/verify-payment] Webhook error:', error);
      return NextResponse.json(
        { message: error.message || 'Webhook failed' },
        { status: 500 }
      );
    }
  }

  // Mode 2: Authenticated client-side Razorpay checkout verification
  try {
    const authHeader = request.headers.get('Authorization');
    const idToken = authHeader?.startsWith('Bearer ')
      ? authHeader.slice('Bearer '.length).trim()
      : null;

    if (!idToken) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: Firebase ID token required' },
        { status: 401 }
      );
    }

    let userId: string;
    try {
      const decoded = await auth().verifyIdToken(idToken);
      userId = decoded.uid;
    } catch {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: invalid Firebase ID token' },
        { status: 401 }
      );
    }

    const body = await request.json().catch(() => ({}));
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = body;

    if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
      return NextResponse.json(
        { success: false, error: 'Missing required payment verification fields' },
        { status: 400 }
      );
    }

    const keySecret = process.env.RAZORPAY_KEY_SECRET || '';
    if (!keySecret) {
      return NextResponse.json(
        { success: false, error: 'RAZORPAY_KEY_SECRET is not configured' },
        { status: 500 }
      );
    }

    const expectedSignature = computeRazorpayCheckoutSignature(
      razorpay_order_id,
      razorpay_payment_id,
      keySecret
    );

    if (!timingSafeHexEqual(expectedSignature, razorpay_signature)) {
      return NextResponse.json(
        { success: false, error: 'Invalid payment signature' },
        { status: 400 }
      );
    }

    const result = await provisionShopOrderAtomically(adminDb, {
      razorpayOrderId: razorpay_order_id,
      razorpayPaymentId: razorpay_payment_id,
      expectedUserId: userId,
    });

    if (!result.ok) {
      return NextResponse.json(
        { success: false, error: result.error },
        { status: result.status }
      );
    }

    if (!result.alreadyProcessed) {
      await notifyAiServiceSubscriptionSync(
        result.shopId,
        result.planId,
        result.amountInr,
        result.paidTill
      );

      if (result.shopOwnerPhone) {
        await notifyMerchantWhatsApp(
          result.shopOwnerPhone,
          result.shopName,
          result.planName,
          result.amountInr,
          result.paidTill
        );
      }
    }

    return NextResponse.json(
      {
        success: true,
        alreadyProcessed: result.alreadyProcessed,
        orderId: result.orderId,
        planId: result.planId,
        planName: result.planName,
        shopId: result.shopId,
        status: 'active',
        paid_till: result.paidTill.toISOString(),
        receipt: result.receipt,
      },
      { status: 200 }
    );
  } catch (error: any) {
    console.error('[/api/verify-payment] Verification error:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Verification failed' },
      { status: 500 }
    );
  }
}
