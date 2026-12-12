import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import {
  publishServerEvent,
  type PublishResult,
  type ServerEventPayload,
} from '@/lib/services/server-event-publisher';
import { handleSupabaseIngest } from '@/lib/supabase-ingest';

export const dynamic = 'force-dynamic';

const SUPPORTED_EVENT_TYPES = new Set<ServerEventPayload['type']>([
  'KHATA_PARSED',
  'MERCHANT_ONBOARDING_HANDOFF',
  'DELIVERY_STATUS_UPDATED',
  'MRR_REPORT_SCHEDULED',
  'APPROVAL_REQUIRED',
  'APPROVAL_RESOLVED',
  'STORE_ONBOARDED',
  'SALE_ADD',
]);

export async function POST(request: NextRequest) {
  let publishResult: PublishResult | undefined;

  const result = await handleSupabaseIngest(request, {
    insertRow: async (_table, row) => {
      const eventType = String(row.event_type || '');
      const shopId = typeof row.shop_id === 'string' ? row.shop_id : undefined;
      const ingestSource = typeof row.source === 'string' ? row.source : 'APP';
      const payload =
        row.payload && typeof row.payload === 'object'
          ? (row.payload as Record<string, unknown>)
          : {};
      const createdAt =
        typeof row.created_at === 'string'
          ? row.created_at
          : new Date().toISOString();

      const coreEngineUrl =
        process.env.CORE_ENGINE_URL ||
        process.env.NEXT_PUBLIC_API_URL ||
        'http://localhost:3000';

      const mappedType: ServerEventPayload['type'] = SUPPORTED_EVENT_TYPES.has(
        eventType as ServerEventPayload['type']
      )
        ? (eventType as ServerEventPayload['type'])
        : 'KHATA_PARSED';

      const idempotencyKey = `ingest:${shopId || 'platform'}:${eventType}:${crypto.randomUUID()}`;

      const published = await publishServerEvent(
        {
          type: mappedType,
          source: 'APP',
          idempotencyKey,
          actor: {
            id: 'dukaan-in-next-ingest',
            role: 'finance',
          },
          payload: {
            ...payload,
            shopId: shopId ?? payload.shopId,
            originalEventType: eventType,
          },
          metadata: {
            ingestSource,
            createdAt,
          },
        },
        { coreEngineUrl }
      );

      if (!published.success) {
        throw new Error(published.error || 'Core Engine event ingestion failed');
      }

      publishResult = published;
    },
  });

  if (result.status === 200) {
    return NextResponse.json(
      {
        message: 'Event ingested to Core Engine PostgreSQL successfully.',
        eventId: publishResult?.eventId,
        outboxId: publishResult?.outboxId,
        duplicate: publishResult?.duplicate,
      },
      { status: 200 }
    );
  }

  return NextResponse.json(result.body, { status: result.status });
}
