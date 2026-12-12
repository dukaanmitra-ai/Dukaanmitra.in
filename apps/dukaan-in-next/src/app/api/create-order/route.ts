
import { NextResponse } from 'next/server';
import { adminDb } from '@/lib/firebase-admin';
import { verifyFirebaseRequest, verifyShopMembership } from '@/lib/api-auth';
import Razorpay from 'razorpay';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';

export const dynamic = 'force-dynamic';

const planDetails: Record<string, { amount: number; name: string }> = {
  mitra: { amount: 499, name: 'Mitra Plan' },
  vyapari_pro: { amount: 999, name: 'Vyapari Pro' },
  merchant_pro: { amount: 299, name: 'Merchant Pro' },
  growth: { amount: 899, name: 'Growth + Supply' },
  basic: { amount: 1999, name: 'Basic Plan' },
  pro: { amount: 4999, name: 'Pro Plan' },
};

const requestBodySchema = z.object({
  shopId: z.string().min(1),
  plan: z.enum(['mitra', 'vyapari_pro', 'merchant_pro', 'growth', 'basic', 'pro']),
});

export async function POST(request: Request) {
  try {
    const authResult = await verifyFirebaseRequest(request);
    if (!authResult.ok) {
      return authResult.response;
    }
    const userId = authResult.user.uid;

    const { RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET } = process.env;
    if (!RAZORPAY_KEY_ID || !RAZORPAY_KEY_SECRET) {
      return NextResponse.json({ message: 'Payment gateway not configured' }, { status: 500 });
    }

    const body = await request.json().catch(() => null);
    const validation = requestBodySchema.safeParse(body);
    if (!validation.success) {
      return NextResponse.json({ message: 'Invalid request' }, { status: 400 });
    }
    const { shopId, plan } = validation.data;

    const membership = await verifyShopMembership(userId, shopId);
    if (!membership.ok) {
      return membership.response;
    }

    const firestore = adminDb;
    const razorpay = new Razorpay({
      key_id: RAZORPAY_KEY_ID,
      key_secret: RAZORPAY_KEY_SECRET,
    });

    const amount = planDetails[plan].amount;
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
