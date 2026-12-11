import { NextResponse } from 'next/server';
import { parseTransaction } from '@/ai/flows/transaction-parser-flow';
import {
  AuthGuardError,
  MERCHANT_ROLES,
  enforceRole,
  enforceTenantAccess,
  requireVerifiedActor,
} from '@/lib/server-auth';

export const runtime = 'nodejs';

export async function POST(req: Request) {
  try {
    const actor = await requireVerifiedActor(req, { route: '/api/parse-transaction' });
    await enforceRole(actor, MERCHANT_ROLES, { route: '/api/parse-transaction' });

    const body = (await req.json().catch(() => null)) as { query?: string; shopId?: string } | null;
    const requestedShopId = typeof body?.shopId === 'string' && body.shopId.trim() ? body.shopId.trim() : undefined;
    const resolvedShopId = requestedShopId
      ? await enforceTenantAccess(actor, requestedShopId, { route: '/api/parse-transaction' })
      : actor.shopId;

    if (!resolvedShopId) {
      return NextResponse.json({ error: 'Shop context is required' }, { status: 403 });
    }

    const query = body?.query?.trim();

    if (!query) {
      return NextResponse.json({ error: 'Query is required' }, { status: 400 });
    }

    const result = await parseTransaction({ query });
    return NextResponse.json({ ...result, shopId: resolvedShopId });
  } catch (error) {
    if (error instanceof AuthGuardError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.status }
      );
    }
    console.error('Parse transaction API error:', error);
    return NextResponse.json(
      { error: 'Failed to parse transaction' },
      { status: 500 }
    );
  }
}
