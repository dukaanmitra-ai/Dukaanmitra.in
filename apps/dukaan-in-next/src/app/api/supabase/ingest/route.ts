import { NextRequest, NextResponse } from 'next/server';
import { coreApi } from '@/lib/core-api';
import { handleSupabaseIngest } from '@/lib/supabase-ingest';

export const dynamic = 'force-dynamic';

const CANONICAL_EVENT_TYPES = new Set([
  'WHATSAPP_MESSAGE_RECEIVED',
  'BILL_PARSED',
  'CUSTOMER_UPDATED',
  'OUTBOUND_MESSAGE_READY',
  'SALE_ADD',
  'VOICE_TRANSCRIBED',
  'MEDIA_RECEIVED',
  'OCR_COMPLETED',
  'DETECTION_COMPLETED',
  'INVENTORY_INTENT',
  'STOCK_MOVED',
  'ONBOARD_START',
  'STORE_ONBOARDED',
  'KNOWLEDGE_CAPTURED',
]);

export async function POST(request: NextRequest) {
  const result = await handleSupabaseIngest(request, {
    insertRow: async (_table, row) => {
      const eventType = typeof row.event_type === 'string' ? row.event_type : 'KNOWLEDGE_CAPTURED';
      const shopId = typeof row.shop_id === 'string' ? row.shop_id : undefined;
      const source = typeof row.source === 'string' ? row.source : 'APP';
      const payload =
        row.payload && typeof row.payload === 'object'
          ? (row.payload as Record<string, unknown>)
          : {};
      const createdAt =
        typeof row.created_at === 'string' ? row.created_at : new Date().toISOString();

      const canonicalType = CANONICAL_EVENT_TYPES.has(eventType)
        ? eventType
        : 'KNOWLEDGE_CAPTURED';

      await coreApi.ingestEvent(
        {
          type: canonicalType,
          source: 'SYSTEM',
          payload: {
            ...payload,
            storeId: shopId,
            originalEventType: eventType,
          },
          metadata: {
            ingestedFrom: 'dukaan-in-next',
            originalSource: source,
            createdAt,
          },
        },
        {
          actorId: 'dukaan-in-next-ingest',
          role: 'STAFF',
          storeId: shopId,
        }
      );
    },
  });

  if (result.status === 200) {
    return NextResponse.json(
      { message: 'Event forwarded to canonical core-engine PostgreSQL API.' },
      { status: 202 }
    );
  }

  return NextResponse.json(result.body, { status: result.status });
}
