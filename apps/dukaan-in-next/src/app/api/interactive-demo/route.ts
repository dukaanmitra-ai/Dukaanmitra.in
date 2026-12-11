import { NextResponse } from 'next/server';
import { invokeUnifiedCopilotGenerate } from '@/ai/copilot-client';

export const runtime = 'nodejs';

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as { query?: string; shopId?: string };
    const query = body?.query?.trim();

    if (!query) {
      return NextResponse.json({ error: 'Query is required' }, { status: 400 });
    }

    const result = await invokeUnifiedCopilotGenerate({
      prompt: query,
      shopId: body.shopId,
      channel: 'dukaan-in-next-demo',
      authorization: req.headers.get('authorization'),
    });
    return NextResponse.json({ response: result.text, provider: result.provider });
  } catch (error) {
    console.error('Interactive demo API error:', error);
    return NextResponse.json(
      { error: 'Failed to process interactive demo request' },
      { status: 500 }
    );
  }
}
