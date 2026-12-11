import crypto from 'crypto';

const CORE_ENGINE_URL =
  process.env.CORE_ENGINE_URL ||
  process.env.NEXT_PUBLIC_CORE_ENGINE_URL ||
  'http://localhost:3000';

export interface CoreEngineLedgerMutation {
  customerPhone: string;
  customerName?: string;
  amount: number;
  items?: string;
  type: 'sale' | 'udhaar' | 'credit' | 'payment' | 'adjustment';
  source?: string;
  approvalId?: string;
  metadata?: Record<string, unknown>;
}

export async function commitCanonicalLedgerEntry(
  shopId: string,
  payload: CoreEngineLedgerMutation,
  options: {
    authToken?: string;
    idempotencyKey?: string;
  } = {}
): Promise<{ id: string; deduplicated: boolean }> {
  const idempotencyKey = options.idempotencyKey || `dukaan_in_${crypto.randomUUID()}`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Idempotency-Key': idempotencyKey,
  };
  if (options.authToken) {
    headers['Authorization'] = `Bearer ${options.authToken}`;
  } else if (process.env.CORE_ENGINE_SERVICE_TOKEN) {
    headers['Authorization'] = `Bearer ${process.env.CORE_ENGINE_SERVICE_TOKEN}`;
  }

  const res = await fetch(
    `${CORE_ENGINE_URL}/api/ledger/${encodeURIComponent(shopId)}/entries`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        ...payload,
        source: payload.source || 'DUKAAN_IN',
        idempotencyKey,
      }),
    }
  );

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `core-engine ledger write failed (${res.status})`);
  }
  return {
    id: data.entry?.id || idempotencyKey,
    deduplicated: Boolean(data.deduplicated),
  };
}

export async function fetchCanonicalLedger(shopId: string, authToken?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const token = authToken || process.env.CORE_ENGINE_SERVICE_TOKEN;
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  const res = await fetch(
    `${CORE_ENGINE_URL}/api/ledger/${encodeURIComponent(shopId)}`,
    { headers }
  );
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `core-engine ledger read failed (${res.status})`);
  }
  return res.json();
}
