import crypto from 'crypto';

export type FiveTierRole =
  | 'super_admin'
  | 'sales_rep'
  | 'delivery_lead'
  | 'finance'
  | 'client';

export interface CoreEngineActor {
  id: string;
  role: string;
  shopId?: string;
}

export interface CoreEngineRequestOptions {
  coreEngineUrl?: string;
  serviceToken?: string;
  hmacSecret?: string;
  fetchImpl?: typeof fetch;
}

const VALID_ROLES = new Set<FiveTierRole>([
  'super_admin',
  'sales_rep',
  'delivery_lead',
  'finance',
  'client',
]);

export function mapToFiveTierRole(role: string): FiveTierRole {
  if (VALID_ROLES.has(role as FiveTierRole)) {
    return role as FiveTierRole;
  }
  if (role === 'system') return 'finance';
  if (role === 'owner' || role === 'staff') return 'client';
  return 'client';
}

export function resolveCoreEngineBaseUrl(override?: string): string {
  return (
    override ||
    process.env.CORE_ENGINE_URL ||
    process.env.NEXT_PUBLIC_API_URL ||
    'http://localhost:3000'
  ).replace(/\/+$/, '');
}

function buildSignedHeaders(
  rawBody: string,
  actor: CoreEngineActor,
  options: CoreEngineRequestOptions = {},
  extraHeaders: Record<string, string> = {}
): Record<string, string> {
  const serviceToken =
    options.serviceToken ||
    process.env.CORE_ENGINE_SERVICE_TOKEN ||
    process.env.INTEGRATION_SERVICE_TOKEN ||
    '';
  const hmacSecret =
    options.hmacSecret ||
    process.env.CORE_ENGINE_HMAC_SECRET ||
    process.env.INTEGRATION_HMAC_SECRET ||
    '';

  const normalizedRole = mapToFiveTierRole(actor.role);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Actor-Id': actor.id,
    'X-Actor-Role': normalizedRole,
    ...extraHeaders,
  };

  if (actor.shopId) {
    headers['X-Store-Id'] = actor.shopId;
  }
  if (serviceToken) {
    headers['X-Service-Token'] = serviceToken;
  }
  if (hmacSecret) {
    const digest = crypto
      .createHmac('sha256', hmacSecret)
      .update(rawBody, 'utf8')
      .digest('hex');
    headers['X-DukaanMitra-Signature'] = `sha256=${digest}`;
  }

  return headers;
}

async function coreEngineFetch<T>(
  path: string,
  method: 'GET' | 'POST',
  actor: CoreEngineActor,
  body?: Record<string, unknown>,
  options: CoreEngineRequestOptions = {},
  extraHeaders: Record<string, string> = {}
): Promise<T> {
  const baseUrl = resolveCoreEngineBaseUrl(options.coreEngineUrl);
  const rawBody = body ? JSON.stringify(body) : '';
  const headers = buildSignedHeaders(rawBody, actor, options, extraHeaders);
  const fetchFn = options.fetchImpl || globalThis.fetch;

  const response = await fetchFn(`${baseUrl}${path}`, {
    method,
    headers,
    body: method === 'POST' ? rawBody : undefined,
    cache: 'no-store',
  });

  const json = (await response.json().catch(() => ({}))) as Record<string, any>;
  if (!response.ok || json.success === false) {
    const errorMessage =
      (typeof json.error === 'string' && json.error) ||
      `Core Engine error (${response.status})`;
    const err = new Error(errorMessage) as Error & { statusCode?: number };
    err.statusCode = response.status;
    throw err;
  }

  return json as T;
}

export async function getCoreStore(
  storeId: string,
  actor: CoreEngineActor,
  options?: CoreEngineRequestOptions
): Promise<{ id: string; name: string; status: string; totalSales: number; totalUdhaar: number }> {
  const res = await coreEngineFetch<{
    store: { id: string; name: string; status: string; totalSales: number; totalUdhaar: number };
  }>(`/api/v1/stores/${encodeURIComponent(storeId)}`, 'GET', { ...actor, shopId: storeId }, undefined, options);
  return res.store;
}

export async function recordCoreLedgerEntry(
  storeId: string,
  actor: CoreEngineActor,
  payload: {
    customerPhone: string;
    customerName?: string;
    entryType: 'credit' | 'payment' | 'sale';
    amount: number;
    item?: string;
    notes?: string;
    source?: string;
    idempotencyKey: string;
    correlationId?: string;
  },
  options?: CoreEngineRequestOptions
): Promise<{ entryId: string; duplicate: boolean; balanceAfter?: number }> {
  const res = await coreEngineFetch<{
    entry: { id: string; balanceAfter?: number };
    duplicate?: boolean;
  }>(
    `/api/v1/stores/${encodeURIComponent(storeId)}/ledger`,
    'POST',
    { ...actor, shopId: storeId },
    payload,
    options,
    { 'Idempotency-Key': payload.idempotencyKey }
  );

  return {
    entryId: res.entry.id,
    duplicate: Boolean(res.duplicate),
    balanceAfter: res.entry.balanceAfter,
  };
}

export async function createCoreApprovalProposal(
  storeId: string,
  actor: CoreEngineActor,
  payload: {
    actionType: string;
    payload: Record<string, unknown>;
    riskLevel?: 'MEDIUM' | 'HIGH' | 'CRITICAL';
    idempotencyKey: string;
  },
  options?: CoreEngineRequestOptions
): Promise<{ proposalId: string; checkpointId?: string; status: string }> {
  const res = await coreEngineFetch<{
    proposal: { id: string; status: string };
    checkpointId?: string;
  }>(
    `/api/v1/stores/${encodeURIComponent(storeId)}/proposals`,
    'POST',
    { ...actor, shopId: storeId },
    payload,
    options,
    { 'Idempotency-Key': payload.idempotencyKey }
  );

  return {
    proposalId: res.proposal.id,
    checkpointId: res.checkpointId,
    status: res.proposal.status,
  };
}

export async function getCoreMrrSummary(
  actor: CoreEngineActor,
  options?: CoreEngineRequestOptions
): Promise<{
  totalStores: number;
  activeStores: number;
  totalSales: number;
  totalUdhaar: number;
  totalMrr: number;
}> {
  const res = await coreEngineFetch<{
    summary: {
      totalStores: number;
      activeStores: number;
      totalSales: number;
      totalUdhaar: number;
      totalMrr: number;
    };
  }>(`/api/v1/analytics/mrr`, 'GET', actor, undefined, options);
  return res.summary;
}
