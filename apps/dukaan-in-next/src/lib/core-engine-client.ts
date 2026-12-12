export interface CoreLedgerEntry {
  id: string;
  storeId: string;
  customerId?: string;
  customerName?: string;
  customerPhone?: string;
  entryType: string;
  amount: number;
  description?: string;
  source: string;
  idempotencyKey: string;
  proposalId?: string;
  createdAt: string;
}

const CORE_ENGINE_URL = (
  process.env.NEXT_PUBLIC_CORE_ENGINE_URL ||
  process.env.NEXT_PUBLIC_API_URL ||
  'http://localhost:3000'
).replace(/\/$/, '');

function generateIdempotencyKey(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function getHeaders(storeId: string, idempotencyKey?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Actor-Id': `merchant_${storeId}`,
    'X-Actor-Role': 'client',
    'X-Store-Id': storeId,
    'X-Client-Source': 'CONSUMER_APP',
  };
  if (idempotencyKey) {
    headers['Idempotency-Key'] = idempotencyKey;
  }
  return headers;
}

export async function fetchStoreLedger(storeId: string, limit = 50): Promise<CoreLedgerEntry[]> {
  const resp = await fetch(
    `${CORE_ENGINE_URL}/api/v1/ledger?storeId=${encodeURIComponent(storeId)}&limit=${limit}`,
    { headers: getHeaders(storeId), cache: 'no-store' }
  );
  const data = await resp.json();
  if (!resp.ok) {
    throw new Error(data.error || `Failed to load ledger (${resp.status})`);
  }
  return data.entries || [];
}

export async function createStoreLedgerEntry(input: {
  storeId: string;
  customerName?: string;
  customerPhone?: string;
  entryType: 'credit' | 'payment' | 'debit' | 'sale';
  amount: number;
  description?: string;
  source?: string;
  idempotencyKey?: string;
}): Promise<{
  success: boolean;
  requiresApproval?: boolean;
  entry?: CoreLedgerEntry;
  proposal?: { id: string; status: string };
}> {
  const key = input.idempotencyKey || generateIdempotencyKey('consumer_ledger');
  const resp = await fetch(`${CORE_ENGINE_URL}/api/v1/ledger`, {
    method: 'POST',
    headers: getHeaders(input.storeId, key),
    body: JSON.stringify({
      storeId: input.storeId,
      customerName: input.customerName,
      customerPhone: input.customerPhone,
      entryType: input.entryType,
      amount: input.amount,
      description: input.description,
      source: input.source || 'CONSUMER_APP',
      idempotencyKey: key,
    }),
  });
  const data = await resp.json();
  if (!resp.ok) {
    throw new Error(data.error || `Failed to save ledger entry (${resp.status})`);
  }
  return data;
}
