import { NextResponse } from 'next/server';
import { adminDb } from '@/lib/firebase-admin';
import Razorpay from 'razorpay';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { auth } from 'firebase-admin';
import { getPaidPlanById } from '@/lib/plans';

export const dynamic = 'force-dynamic';

const requestBodySchema = z
  .object({
    shopId: z.string().min(1),
    planId: z.enum(['merchant_pro', 'growth_supply']).optional(),
    plan: z.enum(['merchant_pro', 'growth_supply']).optional(),
  })
  .refine((data) => Boolean(data.planId || data.plan), {
    message: 'planId is required and must be merchant_pro or growth_supply',
  });

export async function POST(request: Request) {
  try {
    const authHeader = request.headers.get('Authorization');
    const idToken = authHeader?.startsWith('Bearer ')
      ? authHeader.slice('Bearer '.length).trim()
      : null;

    if (!idToken) {
      return NextResponse.json(
        { message: 'Unauthorized: Firebase ID token required' },
        { status: 401 }
      );
    }

    let userId: string;
    try {
      const decodedToken = await auth().verifyIdToken(idToken);
      userId = decodedToken.uid;
    } catch {
      return NextResponse.json(
        { message: 'Unauthorized: invalid Firebase ID token' },
        { status: 401 }
      );
    }

    const body = await request.json().catch(() => null);
    const validation = requestBodySchema.safeParse(body);
    if (!validation.success) {
      return NextResponse.json(
        {
          message:
            'Invalid request: shopId and canonical planId (merchant_pro or growth_supply) are required',
        },
        { status: 400 }
      );
    }
    const { shopId } = validation.data;
    const requestedPlanId = validation.data.planId || validation.data.plan;
    const canonicalPlan = getPaidPlanById(requestedPlanId);
    if (!canonicalPlan) {
      return NextResponse.json(
        { message: 'Invalid canonical planId' },
        { status: 400 }
      );
    }

    const { RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET } = process.env;
    if (!RAZORPAY_KEY_ID || !RAZORPAY_KEY_SECRET) {
      return NextResponse.json(
        { message: 'Payment gateway credentials are not configured on the server' },
        { status: 503 }
      );
    }

    const firestore = adminDb;
    const shopDoc = await firestore.collection('shops').doc(shopId).get();
    if (!shopDoc.exists || shopDoc.data()?.owner_id !== userId) {
      return NextResponse.json({ message: 'Forbidden' }, { status: 403 });
    }

    // Server-computed amount strictly from canonical plan catalog; client-supplied amount is ignored.
    const amountInr = canonicalPlan.monthlyPriceInr;
    const amountInPaise = canonicalPlan.monthlyPricePaise;
    const receipt = `rcpt_${randomBytes(12).toString('base64url')}`;

    const razorpay = new Razorpay({
      key_id: RAZORPAY_KEY_ID,
      key_secret: RAZORPAY_KEY_SECRET,
    });

    const razorpayOrder = await razorpay.orders.create({
      amount: amountInPaise,
      currency: 'INR',
      receipt,
      notes: {
        shopId,
        userId,
        planId: canonicalPlan.id,
      },
    });

    const orderRef = firestore.collection('orders').doc(razorpayOrder.id);
    await orderRef.set({
      id: razorpayOrder.id,
      orderId: razorpayOrder.id,
      razorpayOrderId: razorpayOrder.id,
      shopId,
      userId,
      planId: canonicalPlan.id,
      planName: canonicalPlan.name,
      amount: amountInr,
      amountPaise: amountInPaise,
      currency: 'INR',
      receipt,
      status: 'created',
      createdAt: new Date(),
    });

    return NextResponse.json(
      {
        ...razorpayOrder,
        order_id: razorpayOrder.id,
        orderId: razorpayOrder.id,
        planId: canonicalPlan.id,
        planName: canonicalPlan.name,
        amount: amountInPaise,
        amountInr,
        receipt,
      },
      { status: 200 }
    );
  } catch (error: any) {
    console.error('[/api/create-order] Error:', error);
    return NextResponse.json(
      { message: 'Internal server error' },
      { status: 500 }
    );
  }
}
