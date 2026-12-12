
import { NextResponse } from 'next/server';
import { adminDb } from '@/lib/firebase-admin';
import Razorpay from 'razorpay';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { auth } from 'firebase-admin';
import { CHECKOUT_PLAN_IDS, PLAN_CATALOG } from '@/lib/plans';

export const dynamic = 'force-dynamic';

const { RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET } = process.env;

const storefrontPlanAmounts: Record<string, number> = {
  mitra: 499,
  vyapari_pro: 999,
  merchant_pro: 299,
  growth: 899,
};

const ALL_CHECKOUT_PLAN_IDS = [
  ...CHECKOUT_PLAN_IDS,
  'mitra',
  'vyapari_pro',
  'merchant_pro',
  'growth',
] as const;

const requestBodySchema = z.object({
  shopId: z.string().min(1),
  plan: z.enum(ALL_CHECKOUT_PLAN_IDS),
});

export async function POST(request: Request) {
  try {
    const idToken = request.headers.get('Authorization')?.split('Bearer ')[1];
    if (!idToken) {
      return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
    }

    const firestore = adminDb;
    const decodedToken = await auth().verifyIdToken(idToken);
    const userId = decodedToken.uid;

    const body = await request.json();
    const validation = requestBodySchema.safeParse(body);
    if (!validation.success) {
      return NextResponse.json({ message: 'Invalid request' }, { status: 400 });
    }
    const { shopId, plan } = validation.data;

    const shopDoc = await firestore.collection('shops').doc(shopId).get();
    if (!shopDoc.exists || shopDoc.data()?.owner_id !== userId) {
      return NextResponse.json({ message: 'Forbidden' }, { status: 403 });
    }
    if (!RAZORPAY_KEY_ID || !RAZORPAY_KEY_SECRET) {
      return NextResponse.json(
        { message: 'Payment gateway is not configured.' },
        { status: 503 }
      );
    }

    const razorpay = new Razorpay({
      key_id: RAZORPAY_KEY_ID,
      key_secret: RAZORPAY_KEY_SECRET,
    });

    const amount =
      plan in PLAN_CATALOG
        ? PLAN_CATALOG[plan as keyof typeof PLAN_CATALOG].monthlyFeeInr
        : storefrontPlanAmounts[plan];
    const amountInPaise = amount * 100;

    const razorpayOrder = await razorpay.orders.create({
      amount: amountInPaise,
      currency: 'INR',
      receipt: `receipt_${randomBytes(12).toString('base64url')}`,
      notes: { shopId, userId, plan }
    });

    const orderRef = firestore.collection('orders').doc();
    await orderRef.set({
      id: orderRef.id,
      shopId,
      userId,
      plan,
      amount,
      currency: 'INR',
      razorpayOrderId: razorpayOrder.id,
      status: 'created',
      createdAt: new Date(),
    });

    return NextResponse.json(razorpayOrder, { status: 200 });

  } catch (error: any) {
    console.error('[/api/create-order] Error:', error);
    return NextResponse.json({ message: 'Internal server error' }, { status: 500 });
  }
}
