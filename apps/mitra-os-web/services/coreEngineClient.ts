export type UserRole = 'super_admin' | 'sales_rep' | 'delivery_lead' | 'finance' | 'client';

export interface CoreActorSession {
  actorId: string;
  role: UserRole;
  storeId?: string;
  token?: string;
}

export interface ApprovalProposalDTO {
  id: string;
  storeId: string;
  actorId: string;
  actorRole: string;
  actionType: string;
  requiredRole: string;
  source: string;
  payload: Record<string, any>;
  status: 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED' | 'EXPIRED';
  idempotencyKey: string;
  decisionReason?: string;
  resolvedBy?: string;
  resolvedRole?: string;
  resolvedAt?: string;
  expiresAt: string;
  ledgerEntryId?: string;
  n8nDispatchId?: string;
  createdAt: string;
}

export interface LedgerEntryDTO {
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

const DEFAULT_BASE_URL =
  (typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_CORE_ENGINE_URL) ||
  (typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_API_URL) ||
  'http://localhost:3000';

function generateIdempotencyKey(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function getDefaultSession(): CoreActorSession {
  if (typeof window !== 'undefined') {
    const stored = window.localStorage.getItem('dukaanmitra_actor_session');
    if (stored) {
      try {
        return JSON.parse(stored);
      } catch {
        // ignore invalid json
      }
    }
  }
  return { actorId: 'studio-operator', role: 'super_admin' };
}

function buildHeaders(session: CoreActorSession, idempotencyKey?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Actor-Id': session.actorId,
    'X-Actor-Role': session.role,
    'X-Client-Source': 'STUDIO_OS',
  };
  if (session.storeId) headers['X-Store-Id'] = session.storeId;
  if (session.token) headers['Authorization'] = `Bearer ${session.token}`;
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  return headers;
}

export const coreEngineClient = {
  baseUrl: DEFAULT_BASE_URL.replace(/\/$/, ''),

  async postLedgerEntry(
    input: {
      storeId: string;
      customerName?: string;
      customerPhone?: string;
      entryType: string;
      amount: number;
      description?: string;
      requiresApproval?: boolean;
      idempotencyKey?: string;
    },
    session: CoreActorSession = getDefaultSession()
  ): Promise<{ success: boolean; requiresApproval?: boolean; entry?: LedgerEntryDTO; proposal?: ApprovalProposalDTO }> {
    const key = input.idempotencyKey || generateIdempotencyKey('studio_ledger');
    const resp = await fetch(`${this.baseUrl}/api/v1/ledger`, {
      method: 'POST',
      headers: buildHeaders({ ...session, storeId: input.storeId }, key),
      body: JSON.stringify({
        storeId: input.storeId,
        customerName: input.customerName,
        customerPhone: input.customerPhone,
        entryType: input.entryType,
        amount: input.amount,
        description: input.description,
        source: 'STUDIO_OS',
        requiresApproval: input.requiresApproval,
        idempotencyKey: key,
      }),
    });
    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(data.error || `Ledger write failed (${resp.status})`);
    }
    return data;
  },

  async listLedgerEntries(
    storeId: string,
    session: CoreActorSession = getDefaultSession()
  ): Promise<LedgerEntryDTO[]> {
    const resp = await fetch(`${this.baseUrl}/api/v1/ledger?storeId=${encodeURIComponent(storeId)}`, {
      headers: buildHeaders({ ...session, storeId }),
    });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || 'Failed to fetch ledger entries');
    return data.entries || [];
  },

  async listApprovals(
    params?: { storeId?: string; status?: string },
    session: CoreActorSession = getDefaultSession()
  ): Promise<ApprovalProposalDTO[]> {
    const qs = new URLSearchParams();
    if (params?.storeId) qs.set('storeId', params.storeId);
    if (params?.status) qs.set('status', params.status);
    const query = qs.toString() ? `?${qs.toString()}` : '';
    const resp = await fetch(`${this.baseUrl}/api/v1/approvals${query}`, {
      headers: buildHeaders(session),
    });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || 'Failed to fetch approvals');
    return data.proposals || [];
  },

  async approveProposal(
    proposalId: string,
    reason?: string,
    session: CoreActorSession = getDefaultSession(),
    idempotencyKey?: string
  ) {
    const key = idempotencyKey || generateIdempotencyKey(`approve_${proposalId}`);
    const resp = await fetch(`${this.baseUrl}/api/v1/approvals/${encodeURIComponent(proposalId)}/approve`, {
      method: 'POST',
      headers: buildHeaders(session, key),
      body: JSON.stringify({ reason: reason || 'Approved in Studio OS', idempotencyKey: key }),
    });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || `Approval failed (${resp.status})`);
    return data;
  },

  async rejectProposal(
    proposalId: string,
    reason: string,
    session: CoreActorSession = getDefaultSession(),
    idempotencyKey?: string
  ) {
    const key = idempotencyKey || generateIdempotencyKey(`reject_${proposalId}`);
    const resp = await fetch(`${this.baseUrl}/api/v1/approvals/${encodeURIComponent(proposalId)}/reject`, {
      method: 'POST',
      headers: buildHeaders(session, key),
      body: JSON.stringify({ reason, idempotencyKey: key }),
    });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || `Rejection failed (${resp.status})`);
    return data;
  },

  subscribeToApprovals(
    onUpdate: (event: { type: string; data: any }) => void,
    session: CoreActorSession = getDefaultSession()
  ): () => void {
    if (typeof EventSource === 'undefined') {
      return () => {};
    }
    const qs = new URLSearchParams({
      actorId: session.actorId,
      role: session.role,
      source: 'STUDIO_OS',
    });
    if (session.storeId) qs.set('storeId', session.storeId);
    const es = new EventSource(`${this.baseUrl}/api/v1/approvals/stream?${qs.toString()}`);
    const handler = (evt: MessageEvent) => {
      try {
        onUpdate(JSON.parse(evt.data));
      } catch {
        // ignore parse errors
      }
    };
    es.addEventListener('proposal.created', handler);
    es.addEventListener('proposal.approved', handler);
    es.addEventListener('proposal.rejected', handler);
    return () => es.close();
  },
};
