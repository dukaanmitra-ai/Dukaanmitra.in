import { NextResponse } from 'next/server';

export const runtime = 'nodejs';

interface CanonicalKhataParseResult {
  intent: 'UDHAAR_ENTRY' | 'JAMA_ENTRY' | 'INSTANT_SALE' | 'BALANCE_INQUIRY' | 'CLARIFICATION_REQUIRED';
  entry_type: 'debit' | 'credit' | null;
  customer_name?: string | null;
  phone?: string | null;
  amount?: number | null;
  items?: string[];
  mode?: string;
  confidence: number;
  requires_approval: boolean;
  message?: string | null;
  parser_source?: string;
}

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as { query?: string; message?: string; shopId?: string; locale?: string };
    const query = (body?.query || body?.message || '').trim();
    const shopId = body?.shopId?.trim() || undefined;

    if (!query) {
      return NextResponse.json({ error: 'Query is required' }, { status: 400 });
    }

    const aiServicesUrl = (process.env.AI_SERVICES_URL || 'http://localhost:8000').replace(/\/$/, '');
    const upstream = await fetch(`${aiServicesUrl}/api/v1/ai/khata/parse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: query,
        locale: body.locale || 'hi-IN',
        channel: 'dukaan-in-next',
        context: shopId ? `shopId:${shopId}` : undefined,
      }),
      signal: AbortSignal.timeout(2000),
    });

    if (!upstream.ok) {
      const errData = await upstream.json().catch(() => ({}));
      const status = upstream.status >= 400 && upstream.status < 500 ? upstream.status : 502;
      return NextResponse.json(
        { error: errData?.detail || 'Failed to parse transaction via AI service' },
        { status }
      );
    }

    const canonical = (await upstream.json()) as CanonicalKhataParseResult;
    const isPayment = canonical.intent === 'JAMA_ENTRY' || canonical.entry_type === 'credit';
    const itemsText =
      Array.isArray(canonical.items) && canonical.items.length > 0
        ? canonical.items.join(', ')
        : 'Unknown';

    return NextResponse.json({
      // Canonical khata fields
      intent: canonical.intent,
      entry_type: canonical.entry_type,
      mode: canonical.mode || 'UNKNOWN',
      confidence: canonical.confidence,
      requires_approval: canonical.requires_approval,
      message: canonical.message || null,
      parser_source: canonical.parser_source || 'deterministic',
      // QuickAddLedger-compatible fields ('credit' = udhaar/debit, 'payment' = jama/credit)
      phone: canonical.phone || undefined,
      customer_name: canonical.customer_name || 'Customer',
      amount: typeof canonical.amount === 'number' ? canonical.amount : 0,
      items: itemsText,
      type: isPayment ? 'payment' : 'credit',
      confidence_score: canonical.confidence,
    });
  } catch (error) {
    console.error('Parse transaction API error:', error);
    return NextResponse.json(
      { error: 'Failed to parse transaction' },
      { status: 500 }
    );
  }
}
