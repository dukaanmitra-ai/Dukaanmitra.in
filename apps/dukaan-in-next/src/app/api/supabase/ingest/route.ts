import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { coreApi } from '@/lib/core-api';

const IngestionSchema = z.object({
  eventType: z.string().min(1),
  shopId: z.string().min(1).optional(),
  source: z.string().min(1).default('APP'),
  payload: z.record(z.any()).default({}),
  createdAt: z.string().datetime().optional(),
});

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
  try {
    const body = await request.json();
    const parsed = IngestionSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        { message: 'Invalid payload', errors: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const canonicalType = CANONICAL_EVENT_TYPES.has(parsed.data.eventType)
      ? parsed.data.eventType
      : 'KNOWLEDGE_CAPTURED';

    await coreApi.ingestEvent(
      {
        type: canonicalType,
        source: 'SYSTEM',
        payload: {
          ...parsed.data.payload,
          storeId: parsed.data.shopId,
          originalEventType: parsed.data.eventType,
        },
        metadata: {
          ingestedFrom: 'dukaan-in-next',
          originalSource: parsed.data.source,
          createdAt: parsed.data.createdAt ?? new Date().toISOString(),
        },
      },
      {
        actorId: 'dukaan-in-next-ingest',
        role: 'STAFF',
        storeId: parsed.data.shopId,
      }
    );

    return NextResponse.json(
      { message: 'Event forwarded to canonical core-engine PostgreSQL API.' },
      { status: 202 }
    );
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown server error';
    return NextResponse.json({ message: errorMessage }, { status: 500 });
  }
}
