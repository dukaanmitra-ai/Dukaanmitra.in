
import { NextResponse } from 'next/server';
import { adminDb } from '@/lib/firebase-admin';
import Razorpay from 'razorpay';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { auth } from 'firebase-admin';

export const dynamic = 'force-dynamic';

const { RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET } = process.env;

const planDetails: Record<string, { amount: number; name: string }> = {
  'khata-basic': { amount: 0, name: 'Khata Basic' },
  'merchant-pro': { amount: 299, name: 'Merchant Pro' },
  'growth-supply': { amount: 899, name: 'Growth + Supply' },
  merchant_pro: { amount: 299, name: 'Merchant Pro' },
  growth: { amount: 899, name: 'Growth + Supply' },
  // Legacy aliases mapped to aligned paid tiers
  mitra: { amount: 299, name: 'Merchant Pro' },
  vyapari_pro: { amount: 899, name: 'Growth + Supply' },
  basic: { amount: 299, name: 'Merchant Pro' },
  pro: { amount: 899, name: 'Growth + Supply' },
};

const requestBodySchema = z.object({
  shopId: z.string().min(1),
  plan: z.enum([
    'khata-basic',
    'merchant-pro',
    'growth-supply',
    'merchant_pro',
    'growth',
    'mitra',
    'vyapari_pro',
    'basic',
    'pro',
  ]),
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

    const amount = planDetails[plan].amount;
    if (amount === 0) {
      return NextResponse.json(
        { message: 'Khata Basic is free forever and does not require checkout' },
        { status: 400 }
      );
    }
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
