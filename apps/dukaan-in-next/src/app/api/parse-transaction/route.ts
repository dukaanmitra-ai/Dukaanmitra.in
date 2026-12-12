import { NextResponse } from 'next/server';
import { parseTransaction } from '@/ai/flows/transaction-parser-flow';
import { verifyFirebaseRequest } from '@/lib/api-auth';

export const runtime = 'nodejs';

export async function POST(req: Request) {
  try {
    const authResult = await verifyFirebaseRequest(req);
    if (!authResult.ok) {
      return authResult.response;
    }

    const body = (await req.json().catch(() => null)) as { query?: string } | null;
    const query = typeof body?.query === 'string' ? body.query.trim() : '';

    if (!query) {
      return NextResponse.json({ error: 'Query is required' }, { status: 400 });
    }

    const result = await parseTransaction({ query });
    return NextResponse.json(result);
  } catch (error) {
    console.error('Parse transaction API error:', error);
    return NextResponse.json(
      { error: 'Failed to parse transaction' },
      { status: 500 }
    );
  }
}
