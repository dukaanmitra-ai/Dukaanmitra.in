import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { publishServerEvent } from '@/lib/services/server-event-publisher';
import crypto from 'crypto';

const IngestionSchema = z.object({
  eventType: z.string().min(1),
  shopId: z.string().min(1).optional(),
  source: z.string().min(1).default('APP'),
  payload: z.record(z.any()).default({}),
  idempotencyKey: z.string().min(1).optional(),
  actorId: z.string().min(1).optional(),
  actorRole: z.string().min(1).optional(),
  createdAt: z.string().datetime().optional(),
});

const SUPPORTED_EVENT_TYPES = new Set([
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
  try {
    const body = await request.json();
    const parsed = IngestionSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        { message: 'Invalid payload', errors: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const coreEngineUrl =
      process.env.CORE_ENGINE_URL ||
      process.env.NEXT_PUBLIC_API_URL ||
      'http://localhost:3000';

    const mappedType = SUPPORTED_EVENT_TYPES.has(parsed.data.eventType)
      ? (parsed.data.eventType as any)
      : 'KHATA_PARSED';

    const idempotencyKey =
      parsed.data.idempotencyKey ||
      `ingest:${parsed.data.shopId || 'platform'}:${parsed.data.eventType}:${crypto.randomUUID()}`;

    const result = await publishServerEvent(
      {
        type: mappedType,
        source: 'APP',
        idempotencyKey,
        actor: {
          id: parsed.data.actorId || 'dukaan-in-next-ingest',
          role: parsed.data.actorRole || 'finance',
        },
        payload: {
          ...parsed.data.payload,
          shopId: parsed.data.shopId ?? parsed.data.payload.shopId,
          originalEventType: parsed.data.eventType,
        },
        metadata: {
          ingestSource: parsed.data.source,
          createdAt: parsed.data.createdAt ?? new Date().toISOString(),
        },
      },
      { coreEngineUrl }
    );

    if (!result.success) {
      return NextResponse.json(
        { message: result.error || 'Core Engine event ingestion failed' },
        { status: result.status || 502 }
      );
    }

    return NextResponse.json({
      message: 'Event ingested to Core Engine PostgreSQL successfully.',
      eventId: result.eventId,
      outboxId: result.outboxId,
      duplicate: result.duplicate,
    });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown server error';
    return NextResponse.json({ message: errorMessage }, { status: 500 });
  }
}
