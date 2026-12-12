import crypto from 'crypto';
import { z } from 'zod';
import { insertSupabaseRow, type AllowedSupabaseTable } from './supabase';

export const IngestionSchema = z.object({
  eventType: z.string().trim().min(1),
  shopId: z
    .string()
    .trim()
    .min(1)
    .refine((value) => !value.includes('/'), 'Invalid shopId')
    .optional(),
  source: z.string().trim().min(1).default('vercel'),
  payload: z.record(z.any()).default({}),
  createdAt: z.string().datetime().optional(),
});

export interface IngestRequestLike {
  headers: {
    get(name: string): string | null;
  };
  json(): Promise<unknown>;
}

export interface IngestResponseResult {
  status: number;
  body: Record<string, unknown>;
}

export interface IngestDependencies {
  verifyIdToken: (idToken: string) => Promise<{ uid: string }>;
  verifyShopOwnership: (shopId: string, uid: string) => Promise<boolean>;
  insertRow: (
    table: AllowedSupabaseTable,
    row: Record<string, unknown>
  ) => Promise<void>;
  serverSecret?: string;
}

export function extractBearerToken(authHeader: string | null): string | null {
  if (!authHeader) {
    return null;
  }

  const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
  return match ? match[1] : null;
}

export function isValidServerSecret(
  token: string,
  expectedSecret?: string
): boolean {
  if (!expectedSecret || expectedSecret.trim().length === 0) {
    return false;
  }

  const tokenBuffer = Buffer.from(token, 'utf8');
  const secretBuffer = Buffer.from(expectedSecret, 'utf8');

  if (tokenBuffer.length !== secretBuffer.length) {
    return false;
  }

  return crypto.timingSafeEqual(tokenBuffer, secretBuffer);
}

async function defaultVerifyIdToken(idToken: string): Promise<{ uid: string }> {
  await import('./firebase-admin');
  const { getAuth } = await import('firebase-admin/auth');
  const decodedToken = await getAuth().verifyIdToken(idToken, true);
  return { uid: decodedToken.uid };
}

async function defaultVerifyShopOwnership(
  shopId: string,
  uid: string
): Promise<boolean> {
  const { adminDb } = await import('./firebase-admin');
  const shopDoc = await adminDb.collection('shops').doc(shopId).get();
  return shopDoc.exists && shopDoc.data()?.owner_id === uid;
}

export async function handleSupabaseIngest(
  request: IngestRequestLike,
  deps: Partial<IngestDependencies> = {}
): Promise<IngestResponseResult> {
  const token = extractBearerToken(request.headers.get('authorization'));
  if (!token) {
    return { status: 401, body: { message: 'Unauthorized' } };
  }

  const serverSecret =
    deps.serverSecret !== undefined
      ? deps.serverSecret
      : process.env.SUPABASE_INGEST_SECRET;

  let authContext: { mode: 'service' } | { mode: 'user'; uid: string };

  if (isValidServerSecret(token, serverSecret)) {
    authContext = { mode: 'service' };
  } else {
    const verifyIdToken = deps.verifyIdToken ?? defaultVerifyIdToken;
    try {
      const decoded = await verifyIdToken(token);
      if (!decoded?.uid) {
        return { status: 401, body: { message: 'Unauthorized' } };
      }
      authContext = { mode: 'user', uid: decoded.uid };
    } catch (authError) {
      console.warn('[/api/supabase/ingest] Token verification failed:', authError);
      return { status: 401, body: { message: 'Unauthorized' } };
    }
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return { status: 400, body: { message: 'Invalid JSON payload' } };
  }

  const parsed = IngestionSchema.safeParse(body);
  if (!parsed.success) {
    return {
      status: 400,
      body: { message: 'Invalid payload', errors: parsed.error.flatten() },
    };
  }

  try {
    if (authContext.mode === 'user') {
      if (!parsed.data.shopId) {
        return { status: 400, body: { message: 'shopId is required' } };
      }

      const verifyShopOwnership =
        deps.verifyShopOwnership ?? defaultVerifyShopOwnership;
      const isOwner = await verifyShopOwnership(
        parsed.data.shopId,
        authContext.uid
      );

      if (!isOwner) {
        return { status: 403, body: { message: 'Forbidden' } };
      }
    }

    const row = {
      event_type: parsed.data.eventType,
      shop_id: parsed.data.shopId ?? null,
      source: parsed.data.source,
      payload: parsed.data.payload,
      created_at: parsed.data.createdAt ?? new Date().toISOString(),
    };

    const insertRow = deps.insertRow ?? insertSupabaseRow;
    await insertRow('ingestion_events', row);

    return {
      status: 200,
      body: { message: 'Data injected to Supabase successfully.' },
    };
  } catch (error) {
    console.error('[/api/supabase/ingest] Error:', error);
    return { status: 500, body: { message: 'Internal server error' } };
  }
}
