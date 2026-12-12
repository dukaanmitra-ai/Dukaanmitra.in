import { NextResponse } from 'next/server';
import {
  CORE_ENGINE_BASE_URL,
  buildUpiPaymentUri,
  getDemoStore,
  verifyFallbackConsumerToken,
} from '@/lib/storefront-server';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  { params }: { params: { shopId: string } }
) {
  const { shopId } = params;
  const authHeader = request.headers.get('authorization');

  if (!authHeader) {
    return NextResponse.json({ success: false, error: 'Authentication required' }, { status: 401 });
  }

  try {
    const url = new URL(request.url);
    const queryPhone = url.searchParams.get('phone');
    const qs = queryPhone ? `?phone=${encodeURIComponent(queryPhone)}` : '';

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    const res = await fetch(
      `${CORE_ENGINE_BASE_URL}/api/consumer/stores/${encodeURIComponent(shopId)}/khata${qs}`,
      {
        headers: { Authorization: authHeader },
        cache: 'no-store',
        signal: controller.signal,
      }
    );
    clearTimeout(timer);

    if (res.status === 401 || res.status === 403) {
      const errData = await res.json().catch(() => ({ error: 'Forbidden' }));
      return NextResponse.json({ success: false, ...errData }, { status: res.status });
    }
    if (res.ok) {
      const data = await res.json();
      return NextResponse.json(data, { status: 200 });
    }
  } catch {
    // Fall through to verified fallback when core-engine is offline
  }

  const verification = verifyFallbackConsumerToken(authHeader);
  if (verification.status !== 200) {
    return NextResponse.json(
      { success: false, error: verification.error },
      { status: verification.status }
    );
  }

  if (verification.claims.storeId !== shopId) {
    return NextResponse.json(
      { success: false, error: 'Forbidden: token is not scoped to this store' },
      { status: 403 }
    );
  }

  const demo = getDemoStore(shopId);
  if (!demo) {
    return NextResponse.json({ success: false, error: 'Store not found' }, { status: 404 });
  }

  const entries = demo.khataByPhone[verification.claims.phone] || [];
  const pendingBalance = entries.reduce((sum, e) => {
    const mode = e.mode.toUpperCase();
    if (mode === 'KHATA' || mode === 'UDHAAR') return sum + e.amount;
    if (mode === 'KHATA_SETTLEMENT') return sum - e.amount;
    return sum;
  }, 0);

  const normalizedBalance = Math.max(0, Number(pendingBalance.toFixed(2)));
  const upiId = demo.store.upiId || `${demo.store.id}@upi`;

  return NextResponse.json(
    {
      success: true,
      store: {
        id: demo.store.id,
        name: demo.store.name,
        address: demo.store.address,
        upiId,
      },
      shopper: {
        phone: verification.claims.phone,
        name: null,
      },
      pendingBalance: normalizedBalance,
      totalOrders: entries.length,
      entries,
      settlementUpiUri:
        normalizedBalance > 0
          ? buildUpiPaymentUri({
              upiId,
              payeeName: demo.store.name,
              amount: normalizedBalance,
              note: `Khata settlement for ${verification.claims.phone}`,
            })
          : null,
    },
    { status: 200 }
  );
}
