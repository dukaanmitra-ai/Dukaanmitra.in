
import { NextResponse } from 'next/server';
import { adminDb } from '@/lib/firebase-admin';
import Razorpay from 'razorpay';
import shortid from 'shortid';
import { z } from 'zod';
import { auth } from 'firebase-admin';
import {
  CORE_ENGINE_BASE_URL,
  ConsumerOrderRequestSchema,
  buildUpiPaymentUri,
  getDemoStore,
} from '@/lib/storefront-server';

export const dynamic = 'force-dynamic';

const { RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET } = process.env;

const planDetails: Record<string, { amount: number; name: string }> = {
  basic: { amount: 1999, name: 'Basic Plan' },
  pro: { amount: 4999, name: 'Pro Plan' },
};

const requestBodySchema = z.object({
  shopId: z.string(),
  plan: z.enum(['basic', 'pro']),
});

async function handleConsumerStorefrontOrder(rawBody: unknown) {
  const parsed = ConsumerOrderRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, message: 'Invalid order request', details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const { shopId, customerPhone, customerName, paymentMode, items, note } = parsed.data;

  // 1. Primary path: write directly to apps/core-engine
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    const coreRes = await fetch(
      `${CORE_ENGINE_BASE_URL}/api/consumer/stores/${encodeURIComponent(shopId)}/orders`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customerPhone, customerName, paymentMode, items, note }),
        signal: controller.signal,
      }
    );
    clearTimeout(timer);

    const coreJson = await coreRes.json().catch(() => null);
    if (coreRes.status === 409 || coreRes.status === 400 || coreRes.status === 404) {
      return NextResponse.json(
        { success: false, message: coreJson?.error || 'Order validation failed', details: coreJson?.details },
        { status: coreRes.status }
      );
    }

    if (coreRes.ok && coreJson?.order) {
      let razorpayOrder: { id: string; amount: number; currency: string } | null = null;
      if (paymentMode === 'UPI' && RAZORPAY_KEY_ID && RAZORPAY_KEY_SECRET) {
        try {
          const razorpay = new Razorpay({
            key_id: RAZORPAY_KEY_ID,
            key_secret: RAZORPAY_KEY_SECRET,
          });
          const rp = await razorpay.orders.create({
            amount: Math.round(coreJson.order.amount * 100),
            currency: 'INR',
            receipt: `sf_${coreJson.order.id.slice(0, 24)}`,
            notes: { shopId, saleId: coreJson.order.id, customerPhone },
          });
          razorpayOrder = { id: rp.id, amount: Number(rp.amount), currency: rp.currency };
        } catch (rpErr) {
          console.warn('[/api/create-order] Optional Razorpay order creation skipped:', rpErr);
        }
      }

      return NextResponse.json(
        { success: true, order: coreJson.order, razorpayOrder },
        { status: 201 }
      );
    }
  } catch {
    // Fall through to demo storefront checkout when core-engine is offline
  }

  // 2. Resilient demo fallback (same stock validation & deduction contract)
  const demo = getDemoStore(shopId);
  if (!demo) {
    return NextResponse.json({ success: false, message: 'Store not found' }, { status: 404 });
  }

  const productMap = new Map(demo.products.map((p) => [p.id, p]));
  const outOfStockItems: Array<{ productId: string; name: string; requested: number; available: number }> = [];

  for (const item of items) {
    const product = productMap.get(item.productId);
    if (!product) {
      return NextResponse.json(
        { success: false, message: `Product ${item.productId} not found` },
        { status: 404 }
      );
    }
    if (!product.isService && product.currentStock < item.quantity) {
      outOfStockItems.push({
        productId: product.id,
        name: product.name,
        requested: item.quantity,
        available: product.currentStock,
      });
    }
  }

  if (outOfStockItems.length > 0) {
    return NextResponse.json(
      {
        success: false,
        message: 'One or more items exceed available stock',
        details: { outOfStockItems },
      },
      { status: 409 }
    );
  }

  let totalAmount = 0;
  const orderItems = items.map((item) => {
    const product = productMap.get(item.productId)!;
    const lineTotal = Number((product.sellPrice * item.quantity).toFixed(2));
    totalAmount = Number((totalAmount + lineTotal).toFixed(2));
    if (!product.isService) {
      product.currentStock = Math.max(0, product.currentStock - item.quantity);
      product.inStock = product.currentStock > 0;
    }
    return {
      productId: product.id,
      name: product.name,
      quantity: item.quantity,
      unitPrice: product.sellPrice,
      lineTotal,
      remainingStock: product.currentStock,
    };
  });

  const orderId = `ord_${shortid.generate()}`;
  const createdAt = new Date().toISOString();

  if (paymentMode === 'KHATA') {
    if (!demo.khataByPhone[customerPhone]) {
      demo.khataByPhone[customerPhone] = [];
    }
    demo.khataByPhone[customerPhone].unshift({
      id: orderId,
      date: createdAt,
      amount: totalAmount,
      mode: 'KHATA',
      source: 'STOREFRONT',
      items: orderItems.map(({ remainingStock: _r, ...rest }) => rest),
    });
  }

  const upiId = demo.store.upiId || `${demo.store.id}@upi`;
  const upiUri =
    paymentMode === 'UPI'
      ? buildUpiPaymentUri({
          upiId,
          payeeName: demo.store.name,
          amount: totalAmount,
          note: `Order ${orderId} at ${demo.store.name}`,
          ref: orderId,
        })
      : null;

  return NextResponse.json(
    {
      success: true,
      order: {
        id: orderId,
        storeId: shopId,
        storeName: demo.store.name,
        customerPhone,
        amount: totalAmount,
        mode: paymentMode,
        status: paymentMode === 'KHATA' ? 'RECORDED_IN_KHATA' : 'AWAITING_UPI_PAYMENT',
        upiUri,
        items: orderItems,
        createdAt,
      },
    },
    { status: 201 }
  );
}

export async function POST(request: Request) {
  try {
    const body = await request.json();

    // Consumer storefront checkout path
    if (body && Array.isArray(body.items) && body.paymentMode) {
      return await handleConsumerStorefrontOrder(body);
    }

    // Existing merchant subscription plan checkout path
    const firestore = adminDb;
    const razorpay = new Razorpay({
      key_id: RAZORPAY_KEY_ID!,
      key_secret: RAZORPAY_KEY_SECRET!,
    });

    const idToken = request.headers.get('Authorization')?.split('Bearer ')[1];
    if (!idToken) {
      return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
    }
    const decodedToken = await auth().verifyIdToken(idToken);
    const userId = decodedToken.uid;

    const validation = requestBodySchema.safeParse(body);
    if (!validation.success) {
      return NextResponse.json({ message: 'Invalid request' }, { status: 400 });
    }
    const { shopId, plan } = validation.data;

    const shopDoc = await firestore.collection('shops').doc(shopId).get();
    if (!shopDoc.exists || shopDoc.data()?.owner_id !== userId) {
      return NextResponse.json({ message: 'Forbidden' }, { status: 403 });
    }

    const amount = planDetails[plan].amount;
    const amountInPaise = amount * 100;

    const razorpayOrder = await razorpay.orders.create({
      amount: amountInPaise,
      currency: 'INR',
      receipt: `receipt_${shortid.generate()}`,
      notes: { shopId, userId, plan },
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
