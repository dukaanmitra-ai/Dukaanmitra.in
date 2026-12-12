import { NextResponse } from 'next/server';
import {
  CORE_ENGINE_BASE_URL,
  StorefrontSessionSchema,
  getDemoStore,
  signFallbackConsumerToken,
} from '@/lib/storefront-server';

export const dynamic = 'force-dynamic';

export async function POST(
  request: Request,
  { params }: { params: { shopId: string } }
) {
  const { shopId } = params;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ success: false, error: 'Invalid JSON body' }, { status: 400 });
  }

  const parsed = StorefrontSessionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: 'Invalid phone or OTP', details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    const res = await fetch(
      `${CORE_ENGINE_BASE_URL}/api/consumer/stores/${encodeURIComponent(shopId)}/auth/session`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(parsed.data),
        signal: controller.signal,
      }
    );
    clearTimeout(timer);

    if (res.ok) {
      const data = await res.json();
      return NextResponse.json(data, { status: 200 });
    }
  } catch {
    // Fall through to signed fallback token when core-engine is offline
  }

  const demo = getDemoStore(shopId);
  if (!demo) {
    return NextResponse.json({ success: false, error: 'Store not found' }, { status: 404 });
  }

  const token = signFallbackConsumerToken(shopId, parsed.data.phone);
  return NextResponse.json(
    {
      success: true,
      token,
      storeId: shopId,
      phone: parsed.data.phone,
      expiresIn: 60 * 60 * 24,
    },
    { status: 200 }
  );
}
