import { NextResponse } from 'next/server';
import { invokeUnifiedCopilotCommand } from '@/ai/copilot-client';

export const runtime = 'nodejs';

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as { query?: string; shopId?: string };
    const query = body?.query?.trim();

    if (!query) {
      return NextResponse.json({ error: 'Query is required' }, { status: 400 });
    }

    const result = await invokeUnifiedCopilotCommand({
      message: query,
      shopId: body.shopId,
      channel: 'dukaan-in-next',
      authorization: req.headers.get('authorization'),
    });

    return NextResponse.json({
      customer_name: result.proposal?.customer_name || 'Customer',
      amount: result.proposal?.amount || 0,
      items: query,
      type: result.proposal?.entry_type === 'credit' ? 'payment' : 'credit',
      confidence_score: result.type === 'proposal_created' ? 0.95 : 0.7,
      proposal_id: result.proposal_id,
      requires_approval: result.requires_approval ?? false,
      message: result.message,
      provider: result.provider,
    });
  } catch (error) {
    console.error('Parse transaction API error:', error);
    return NextResponse.json(
      { error: 'Failed to parse transaction' },
      { status: 500 }
    );
  }
}
