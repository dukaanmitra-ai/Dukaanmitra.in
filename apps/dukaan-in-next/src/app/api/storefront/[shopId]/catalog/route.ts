import { NextResponse } from 'next/server';
import { CORE_ENGINE_BASE_URL, getDemoStore } from '@/lib/storefront-server';

export const dynamic = 'force-dynamic';

export async function GET(
  _request: Request,
  { params }: { params: { shopId: string } }
) {
  const { shopId } = params;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    const res = await fetch(
      `${CORE_ENGINE_BASE_URL}/api/consumer/stores/${encodeURIComponent(shopId)}/catalog`,
      { cache: 'no-store', signal: controller.signal }
    );
    clearTimeout(timer);

    if (res.ok) {
      const data = await res.json();
      return NextResponse.json({ ...data, source: 'core-engine' }, { status: 200 });
    }
    if (res.status === 404) {
      const demo = getDemoStore(shopId);
      if (!demo) {
        return NextResponse.json({ success: false, error: 'Store not found' }, { status: 404 });
      }
    }
  } catch {
    // Fall through to local verified demo catalog if core-engine is offline
  }

  const demo = getDemoStore(shopId);
  if (!demo) {
    return NextResponse.json({ success: false, error: 'Store not found' }, { status: 404 });
  }

  const categories = Array.from(new Set(demo.products.map((p) => p.category))).sort();
  return NextResponse.json(
    {
      success: true,
      store: demo.store,
      categories,
      products: demo.products,
      source: 'demo-fallback',
    },
    { status: 200 }
  );
}
