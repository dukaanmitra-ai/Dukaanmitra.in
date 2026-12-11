import { getVerifiedIdToken } from '../firebase';

const CORE_ENGINE_BASE_URL =
  import.meta.env.VITE_CORE_ENGINE_URL || 'http://localhost:3000';

function generateIdempotencyKey(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

async function buildAuthHeaders(idempotencyKey?: string): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  const token = await getVerifiedIdToken();
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  if (idempotencyKey) {
    headers['Idempotency-Key'] = idempotencyKey;
  }
  return headers;
}

export interface CoreLedgerSnapshotResponse {
  success: boolean;
  store: {
    id: string;
    name: string;
    totalSales: number;
    totalUdhaar: number;
  };
  entries: Array<{
    id: string;
    type: 'sale' | 'udhaar' | 'credit' | 'payment' | 'adjustment';
    amount: number;
    items?: string | null;
    note?: string | null;
    customerName?: string | null;
    customerPhone?: string | null;
    createdAt: string;
  }>;
  customers: Array<{
    id: string;
    phone: string;
    name: string;
    balance: number;
    totalSales: number;
    totalOrders: number;
  }>;
  approvals: Array<{
    id: string;
    title: string;
    outcome: string;
    reviewerId: string;
    reviewerRole: string;
    reviewedAt: string;
  }>;
}

export interface ApprovalSubmissionPayload {
  actionType: 'ALERT_ACTION' | 'BLAST_CAMPAIGN' | 'LEDGER_MUTATION' | 'KHATA_CORRECTION';
  targetId?: string;
  title: string;
  description?: string;
  outcome: 'APPROVED' | 'REJECTED' | 'EXECUTED';
  payload?: Record<string, unknown>;
}

export interface ApprovalSubmissionResponse {
  success: boolean;
  deduplicated?: boolean;
  approval?: {
    id: string;
    reviewerId: string;
    reviewerRole: string;
    reviewedAt: string;
    outcome: string;
  };
  error?: string;
}

export async function fetchCanonicalStoreLedger(
  storeId: string
): Promise<CoreLedgerSnapshotResponse> {
  const headers = await buildAuthHeaders();
  const res = await fetch(
    `${CORE_ENGINE_BASE_URL}/api/ledger/${encodeURIComponent(storeId)}`,
    { headers }
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `Failed to load canonical ledger (${res.status})`);
  }
  return res.json();
}

export async function submitCanonicalApproval(
  storeId: string,
  payload: ApprovalSubmissionPayload,
  idempotencyKey: string = generateIdempotencyKey('mitra_approval')
): Promise<ApprovalSubmissionResponse> {
  const headers = await buildAuthHeaders(idempotencyKey);
  const res = await fetch(
    `${CORE_ENGINE_BASE_URL}/api/ledger/${encodeURIComponent(storeId)}/approvals`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...payload, idempotencyKey }),
    }
  );
  const data = (await res.json().catch(() => ({}))) as ApprovalSubmissionResponse;
  if (!res.ok) {
    throw new Error(data.error || `Approval failed (${res.status})`);
  }
  return data;
}
