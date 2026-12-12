import { adminDb } from '@/lib/firebase-admin';
import { FieldValue } from 'firebase-admin/firestore';

export interface LedgerMirrorPayload {
  correlationId: string;
  firestoreEntryId: string;
  shopId: string;
  customerPhone: string;
  customerName?: string;
  amount: number;
  type: 'credit' | 'payment';
  item?: string;
  source: string;
  sequenceNumber: number;
  previousHash: string;
  entryHash: string;
  recordedAt: string;
}

export interface MirrorResult {
  mirrored: boolean;
  idempotent?: boolean;
  error?: string;
}

export const LEDGER_SYNC_OUTBOX_COLLECTION = 'ledger_sync_outbox';

/**
 * Mirrors a committed Firestore ledger entry idempotently to core-engine PostgreSQL.
 */
export async function mirrorLedgerEntryToCoreEngine(
  payload: LedgerMirrorPayload,
  fetchImpl: typeof fetch = fetch
): Promise<MirrorResult> {
  const baseUrl = (process.env.CORE_ENGINE_URL || '').replace(/\/+$/, '');
  if (!baseUrl) {
    return {
      mirrored: false,
      error: 'CORE_ENGINE_URL is not configured',
    };
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (process.env.CORE_ENGINE_API_KEY) {
    headers['x-internal-api-key'] = process.env.CORE_ENGINE_API_KEY;
  }

  try {
    const response = await fetchImpl(`${baseUrl}/api/ledger/mirror`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      return {
        mirrored: false,
        error: `Core-engine mirror failed (${response.status}): ${text || response.statusText}`,
      };
    }

    const data = (await response.json().catch(() => ({}))) as { idempotent?: boolean };
    return {
      mirrored: true,
      idempotent: Boolean(data.idempotent),
    };
  } catch (error) {
    return {
      mirrored: false,
      error: error instanceof Error ? error.message : 'Unknown core-engine sync error',
    };
  }
}

/**
 * Persists a failed PostgreSQL mirror attempt into Firestore so self-healing-flow
 * can retry it asynchronously.
 */
export async function enqueueLedgerSyncRetry(
  payload: LedgerMirrorPayload,
  errorMessage: string
): Promise<void> {
  const outboxRef = adminDb
    .collection(LEDGER_SYNC_OUTBOX_COLLECTION)
    .doc(payload.correlationId);

  await outboxRef.set(
    {
      correlationId: payload.correlationId,
      shopId: payload.shopId,
      firestoreEntryId: payload.firestoreEntryId,
      payload,
      status: 'failed',
      retryCount: 0,
      lastError: errorMessage,
      created_at: FieldValue.serverTimestamp(),
      updated_at: FieldValue.serverTimestamp(),
    },
    { merge: true }
  );
}
