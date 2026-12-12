import { NextRequest, NextResponse } from 'next/server';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';
import { adminDb } from '@/lib/firebase-admin';
import { ALL_PLAN_IDS } from '@/lib/plans';
import {
  applyMetricsDeltaInTransaction,
  computeShopMetricsDelta,
  normalizeMrr,
} from '@/lib/metrics';

export const dynamic = 'force-dynamic';

const SHOP_STATUSES = [
  'active',
  'trial',
  'suspended',
  'cancelled',
  'locked',
  'integrity_lock',
] as const;

const updateBusinessSchema = z
  .object({
    name: z.string().min(2).optional(),
    owner_name: z.string().optional(),
    phone: z.string().min(10).optional(),
    plan: z.enum(ALL_PLAN_IDS).optional(),
    mrr: z.coerce.number().min(0).optional(),
    status: z.enum(SHOP_STATUSES).optional(),
    action: z.string().max(100).optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.owner_name !== undefined ||
      data.phone !== undefined ||
      data.plan !== undefined ||
      data.mrr !== undefined ||
      data.status !== undefined,
    { message: 'At least one updatable field is required.' }
  );

export async function PATCH(
  request: NextRequest,
  context: { params: { shopId: string } }
) {
  try {
    const authHeader = request.headers.get('Authorization');
    const idToken = authHeader?.startsWith('Bearer ')
      ? authHeader.slice('Bearer '.length).trim()
      : null;

    if (!idToken) {
      return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
    }

    const decodedToken = await getAuth().verifyIdToken(idToken);
    const actorUid = decodedToken.uid;

    const actorDoc = await adminDb.collection('users').doc(actorUid).get();
    const actorData = actorDoc.data();
    if (!actorDoc.exists || actorData?.role !== 'super_admin' || actorData?.status === 'suspended') {
      return NextResponse.json({ message: 'Forbidden: super_admin role required' }, { status: 403 });
    }

    const shopId = context.params?.shopId;
    if (!shopId) {
      return NextResponse.json({ message: 'Missing shopId' }, { status: 400 });
    }

    const rawBody = await request.json();
    const parsed = updateBusinessSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { message: 'Invalid update payload', errors: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const { action, ...fields } = parsed.data;
    const auditAction =
      action || (fields.status !== undefined && Object.keys(fields).length === 1
        ? 'shop:update:status'
        : 'shop:update:details');

    const shopRef = adminDb.collection('shops').doc(shopId);
    const metricsRef = adminDb.collection('metrics').doc('global');
    const auditRef = adminDb.collection('auditLogs').doc();

    await adminDb.runTransaction(async (transaction) => {
      const [shopSnap, metricsSnap] = await Promise.all([
        transaction.get(shopRef),
        transaction.get(metricsRef),
      ]);

      if (!shopSnap.exists) {
        throw new Error('SHOP_NOT_FOUND');
      }

      const prevShop = shopSnap.data() ?? {};
      const nextStatus = fields.status ?? prevShop.status;
      const nextMrr =
        fields.mrr !== undefined ? normalizeMrr(fields.mrr) : normalizeMrr(prevShop.mrr);

      const shopUpdate: Record<string, unknown> = {
        ...fields,
        updated_at: FieldValue.serverTimestamp(),
      };
      if (fields.mrr !== undefined) {
        shopUpdate.mrr = nextMrr;
      }

      const metricsDelta = computeShopMetricsDelta(
        { status: prevShop.status, mrr: prevShop.mrr },
        { status: nextStatus, mrr: nextMrr }
      );

      transaction.update(shopRef, shopUpdate);

      applyMetricsDeltaInTransaction(
        transaction,
        metricsRef,
        metricsSnap,
        metricsDelta,
        { status: nextStatus, mrr: nextMrr }
      );

      transaction.set(auditRef, {
        id: auditRef.id,
        actorId: actorUid,
        actorRole: 'super_admin',
        action: auditAction,
        targetType: 'shop',
        targetId: shopId,
        shopId,
        before: {
          plan: prevShop.plan ?? null,
          mrr: normalizeMrr(prevShop.mrr),
          status: prevShop.status ?? null,
        },
        after: fields,
        createdAt: FieldValue.serverTimestamp(),
      });
    });

    return NextResponse.json({ success: true, shopId, updated: fields }, { status: 200 });
  } catch (error: any) {
    if (error?.message === 'SHOP_NOT_FOUND') {
      return NextResponse.json({ message: 'Shop not found' }, { status: 404 });
    }
    console.error('[/api/admin/businesses/[shopId]] Error:', error);
    return NextResponse.json(
      { message: error?.message || 'Failed to update business' },
      { status: 500 }
    );
  }
}
