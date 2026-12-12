
import { NextResponse } from 'next/server';
import { adminDb } from '@/lib/firebase-admin';
import Razorpay from 'razorpay';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { auth } from 'firebase-admin';
import { fetchAuthoritativePlan } from '@/lib/catalog';

export const dynamic = 'force-dynamic';

const { RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET } = process.env;

const requestBodySchema = z.object({
  shopId: z.string().min(1),
  planId: z.string().min(2).max(64).regex(/^[a-z0-9-]+$/),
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
      return NextResponse.json(
        { message: 'Invalid request: shopId and valid planId are required' },
        { status: 400 }
      );
    }
    const { shopId, planId } = validation.data;

    const shopDoc = await firestore.collection('shops').doc(shopId).get();
    if (!shopDoc.exists || shopDoc.data()?.owner_id !== userId) {
      return NextResponse.json({ message: 'Forbidden' }, { status: 403 });
    }

    // Fail closed: resolve authoritative INR amount from live core-engine catalog
    const planResult = await fetchAuthoritativePlan(planId);
    if (!planResult.ok) {
      return NextResponse.json(
        { message: planResult.error },
        { status: planResult.status }
      );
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

    const { plan, version } = planResult;
    const amount = plan.priceInr;
    const amountInPaise = Math.round(amount * 100);

    const razorpayOrder = await razorpay.orders.create({
      amount: amountInPaise,
      currency: 'INR',
      receipt: `receipt_${randomBytes(12).toString('base64url')}`,
      notes: {
        shopId,
        userId,
        planId: plan.id,
        planName: plan.name,
        catalogVersion: String(version),
      },
    });

    const orderRef = firestore.collection('orders').doc();
    await orderRef.set({
      id: orderRef.id,
      shopId,
      userId,
      planId: plan.id,
      planName: plan.name,
      catalogVersion: version,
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
