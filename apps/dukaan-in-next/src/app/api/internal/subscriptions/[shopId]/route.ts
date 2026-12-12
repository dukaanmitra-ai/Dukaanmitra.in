import { NextRequest, NextResponse } from 'next/server';
import { adminDb } from '@/lib/firebase-admin';
import { verifyInternalRequest } from '@/lib/internal-auth';
import { getPlanById, PLAN_CATALOG } from '@/lib/plans';
import { normalizeMrr } from '@/lib/metrics';

export const dynamic = 'force-dynamic';

function toIsoDate(value: unknown): string | null {
  if (!value) return null;
  if (typeof value === 'object' && value !== null && 'toDate' in value && typeof (value as any).toDate === 'function') {
    const date = (value as any).toDate();
    return date instanceof Date && !Number.isNaN(date.getTime()) ? date.toISOString() : null;
  }
  if (value instanceof Date) {
    return !Number.isNaN(value.getTime()) ? value.toISOString() : null;
  }
  if (typeof value === 'string' || typeof value === 'number') {
    const date = new Date(value);
    return !Number.isNaN(date.getTime()) ? date.toISOString() : null;
  }
  return null;
}

/**
 * Authenticated server-to-server subscription lookup endpoint backed by Firestore `shops/{shopId}`.
 * Consumed by `apps/ai-services` via HMAC-signed requests so Firestore stays the single source of truth.
 */
export async function GET(
  request: NextRequest,
  context: { params: { shopId: string } }
) {
  const path = request.nextUrl.pathname;
  const authResult = verifyInternalRequest(request.headers, 'GET', path, '');
  if (!authResult.ok) {
    return NextResponse.json(
      { error: authResult.message },
      { status: authResult.status }
    );
  }

  const shopId = context.params?.shopId;
  if (!shopId) {
    return NextResponse.json({ error: 'Missing shopId' }, { status: 400 });
  }

  try {
    const shopSnap = await adminDb.collection('shops').doc(shopId).get();
    if (!shopSnap.exists) {
      return NextResponse.json(
        {
          found: false,
          business_id: shopId,
          plan_tier: PLAN_CATALOG.free.id,
          plan_name: PLAN_CATALOG.free.name,
          status: 'inactive',
          monthly_fee: 0,
          max_sales_per_month: PLAN_CATALOG.free.maxSalesPerMonth,
          features: [...PLAN_CATALOG.free.features],
          expires_at: null,
          source: 'firestore',
        },
        { status: 404 }
      );
    }

    const shopData = shopSnap.data() ?? {};
    const rawStatus = typeof shopData.status === 'string' ? shopData.status : 'inactive';
    const isPaidActive = rawStatus === 'active';
    const canonicalPlan = isPaidActive ? getPlanById(shopData.plan) : PLAN_CATALOG.free;
    const monthlyFee = isPaidActive
      ? typeof shopData.mrr === 'number' && Number.isFinite(shopData.mrr) && shopData.mrr >= 0
        ? normalizeMrr(shopData.mrr)
        : canonicalPlan.monthlyFeeInr
      : 0;

    const expiresAt = toIsoDate(shopData.paid_till ?? shopData.trial_ends_at);

    return NextResponse.json(
      {
        found: true,
        business_id: shopId,
        plan_tier: canonicalPlan.id,
        plan_name: canonicalPlan.name,
        status: rawStatus,
        monthly_fee: monthlyFee,
        max_sales_per_month: canonicalPlan.maxSalesPerMonth,
        features: [...canonicalPlan.features],
        expires_at: expiresAt,
        source: 'firestore',
      },
      { status: 200 }
    );
  } catch (error: any) {
    console.error('[/api/internal/subscriptions/[shopId]] Error:', error);
    return NextResponse.json(
      { error: error?.message || 'Failed to read subscription from Firestore' },
      { status: 500 }
    );
  }
}
