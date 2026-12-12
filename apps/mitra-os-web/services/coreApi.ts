/**
 * Canonical Core Engine REST API Client for mitra-os-web
 *
 * Reads VITE_API_URL (injected via docker-compose.yml / Vite env) and routes
 * all store, customer, ledger, product, stock, and knowledge operations to
 * the canonical core-engine PostgreSQL API.
 */

export type CanonicalRole = 'SUPER_ADMIN' | 'STORE_OWNER' | 'STORE_MANAGER' | 'STAFF' | 'VIEWER';

export interface CoreApiAuthContext {
  actorId?: string;
  role?: CanonicalRole;
  storeId?: string;
  token?: string;
}

const DEFAULT_API_URL = 'http://localhost:3000';

export function getCoreApiBaseUrl(): string {
  const configured =
    (typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_API_URL) ||
    DEFAULT_API_URL;
  return String(configured).replace(/\/+$/, '');
}

function getApiKey(): string {
  return (
    (typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_CORE_API_KEY) ||
    'dev-core-engine-key'
  );
}

function buildHeaders(auth?: CoreApiAuthContext): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (auth?.token) {
    headers['Authorization'] = `Bearer ${auth.token}`;
  } else {
    headers['X-API-Key'] = getApiKey();
    headers['X-Actor-Id'] = auth?.actorId || 'mitra-os-web-user';
    headers['X-Actor-Role'] = auth?.role || 'STORE_OWNER';
  }
  if (auth?.storeId) {
    headers['X-Store-Id'] = auth.storeId;
  }
  return headers;
}

async function apiRequest<T>(
  path: string,
  options: { method?: string; body?: string; headers?: Record<string, string> } = {},
  auth?: CoreApiAuthContext
): Promise<T> {
  const url = `${getCoreApiBaseUrl()}${path}`;
  const response = await fetch(url, {
    ...options,
    headers: {
      ...buildHeaders(auth),
      ...(options.headers || {}),
    },
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data?.error || `Core API request failed (${response.status})`);
  }
  return data as T;
}

export const coreApi = {
  async listStores(auth?: CoreApiAuthContext) {
    const res = await apiRequest<{ success: boolean; stores: any[] }>('/api/v1/stores', { method: 'GET' }, auth);
    return res.stores || [];
  },

  async createStore(
    payload: { name: string; phone: string; ownerId?: string; type?: string; templateKey?: string },
    auth?: CoreApiAuthContext
  ) {
    const res = await apiRequest<{ success: boolean; store: any }>(
      '/api/v1/stores',
      { method: 'POST', body: JSON.stringify(payload) },
      auth
    );
    return res.store;
  },

  async getStore(storeId: string, auth?: CoreApiAuthContext) {
    const res = await apiRequest<{ success: boolean; store: any }>(
      `/api/v1/stores/${encodeURIComponent(storeId)}`,
      { method: 'GET' },
      auth
    );
    return res.store;
  },

  async getStoreSummary(storeId: string, auth?: CoreApiAuthContext) {
    const res = await apiRequest<{ success: boolean; summary: any }>(
      `/api/v1/stores/${encodeURIComponent(storeId)}/summary`,
      { method: 'GET' },
      auth
    );
    return res.summary;
  },

  async listCustomers(storeId: string, auth?: CoreApiAuthContext) {
    const res = await apiRequest<{ success: boolean; customers: any[] }>(
      `/api/v1/stores/${encodeURIComponent(storeId)}/customers`,
      { method: 'GET' },
      auth
    );
    return res.customers || [];
  },

  async createCustomer(
    storeId: string,
    payload: { phone: string; name: string; balance?: number; status?: string },
    auth?: CoreApiAuthContext
  ) {
    const res = await apiRequest<{ success: boolean; customer: any }>(
      `/api/v1/stores/${encodeURIComponent(storeId)}/customers`,
      { method: 'POST', body: JSON.stringify(payload) },
      auth
    );
    return res.customer;
  },

  async listLedger(storeId: string, limit = 50, auth?: CoreApiAuthContext) {
    const res = await apiRequest<{ success: boolean; entries: any[] }>(
      `/api/v1/stores/${encodeURIComponent(storeId)}/ledger?limit=${limit}`,
      { method: 'GET' },
      auth
    );
    return res.entries || [];
  },

  async createLedgerEntry(
    storeId: string,
    payload: {
      type: 'SALE' | 'UDHAAR' | 'PAYMENT' | 'REFUND';
      amount: number;
      mode?: string;
      source?: string;
      customerId?: string;
      customerPhone?: string;
      customerName?: string;
      note?: string;
      items?: Array<{ productId?: string; sku?: string; quantity: number; unitPrice?: number }>;
    },
    auth?: CoreApiAuthContext
  ) {
    return apiRequest<{ success: boolean; entry: any; customer?: any; stockMovements?: any[] }>(
      `/api/v1/stores/${encodeURIComponent(storeId)}/ledger`,
      { method: 'POST', body: JSON.stringify(payload) },
      auth
    );
  },

  async listProducts(storeId: string, auth?: CoreApiAuthContext) {
    const res = await apiRequest<{ success: boolean; products: any[] }>(
      `/api/v1/stores/${encodeURIComponent(storeId)}/products`,
      { method: 'GET' },
      auth
    );
    return res.products || [];
  },

  async listKnowledge(storeId: string, q = '', auth?: CoreApiAuthContext) {
    const query = q ? `?q=${encodeURIComponent(q)}` : '';
    const res = await apiRequest<{ success: boolean; docs: any[] }>(
      `/api/v1/stores/${encodeURIComponent(storeId)}/knowledge${query}`,
      { method: 'GET' },
      auth
    );
    return res.docs || [];
  },

  async createKnowledge(
    storeId: string,
    payload: { kind?: string; title: string; content: string; tags?: string[]; source?: string },
    auth?: CoreApiAuthContext
  ) {
    const res = await apiRequest<{ success: boolean; doc: any }>(
      `/api/v1/stores/${encodeURIComponent(storeId)}/knowledge`,
      { method: 'POST', body: JSON.stringify(payload) },
      auth
    );
    return res.doc;
  },
};
