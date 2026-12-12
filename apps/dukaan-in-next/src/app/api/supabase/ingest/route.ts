import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { insertSupabaseRow } from '@/lib/supabase';
import {
  extractBearerToken,
  timingSafeEqualStrings,
  verifyFirebaseActor,
} from '@/lib/auth/verify-request';

const IngestionSchema = z.object({
  eventType: z.string().min(1),
  shopId: z.string().min(1).optional(),
  source: z.string().min(1).default('vercel'),
  payload: z.record(z.any()).default({}),
  createdAt: z.string().datetime().optional(),
});

export async function POST(request: NextRequest) {
  try {
    const serviceSecret =
      process.env.SUPABASE_INGEST_SECRET || process.env.INTERNAL_SERVICE_SECRET;
    const providedServiceHeader =
      request.headers.get('x-service-token') || extractBearerToken(request);

    let isServiceAuthorized = false;
    if (serviceSecret && providedServiceHeader) {
      isServiceAuthorized = timingSafeEqualStrings(providedServiceHeader, serviceSecret);
    }

    let verifiedActor: { id: string; role: string; shopId?: string } | null = null;
    if (!isServiceAuthorized) {
      const authResult = await verifyFirebaseActor(request);
      if (!authResult.ok) {
        return NextResponse.json(
          { success: false, message: authResult.message },
          { status: authResult.status }
        );
      }
      verifiedActor = authResult.actor;
    }

    const body = await request.json();
    const parsed = IngestionSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        { message: 'Invalid payload', errors: parsed.error.flatten() },
        { status: 400 }
      );
    }

    if (
      verifiedActor &&
      verifiedActor.role !== 'super_admin' &&
      parsed.data.shopId &&
      verifiedActor.shopId !== parsed.data.shopId
    ) {
      return NextResponse.json(
        { success: false, message: 'Forbidden: tenant isolation violation.' },
        { status: 403 }
      );
    }

    const row = {
      event_type: parsed.data.eventType,
      shop_id: parsed.data.shopId ?? verifiedActor?.shopId ?? null,
      source: parsed.data.source,
      payload: parsed.data.payload,
      created_at: parsed.data.createdAt ?? new Date().toISOString(),
    };

    await insertSupabaseRow('ingestion_events', row);

    return NextResponse.json({ message: 'Data injected to Supabase successfully.' });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown server error';
    return NextResponse.json({ message: errorMessage }, { status: 500 });
  }
}
