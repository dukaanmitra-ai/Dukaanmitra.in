/**
 * Canonical Core Engine REST API Client for dukaan-in-next
 *
 * Reads NEXT_PUBLIC_API_URL (or CORE_ENGINE_API_URL on the server) and routes
 * all store, customer, ledger, product, stock, and integration event operations
 * through the canonical core-engine PostgreSQL REST API.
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
    process.env.CORE_ENGINE_API_URL ||
    process.env.NEXT_PUBLIC_API_URL ||
    DEFAULT_API_URL;
  return configured.replace(/\/+$/, '');
}

function getApiKey(): string {
  return (
    process.env.CORE_ENGINE_API_KEY ||
    process.env.NEXT_PUBLIC_CORE_API_KEY ||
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
    headers['X-Actor-Id'] = auth?.actorId || 'dukaan-in-next-user';
    headers['X-Actor-Role'] = auth?.role || 'STORE_OWNER';
  }
  if (auth?.storeId) {
    headers['X-Store-Id'] = auth.storeId;
  }
  return headers;
}

async function apiRequest<T>(
  path: string,
  options: RequestInit = {},
  auth?: CoreApiAuthContext
): Promise<T> {
  const url = `${getCoreApiBaseUrl()}${path}`;
  const response = await fetch(url, {
    ...options,
    headers: {
      ...buildHeaders(auth),
      ...(options.headers || {}),
    },
    cache: 'no-store',
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data?.error || `Core API request failed (${response.status})`);
  }
  return data as T;
}

export const coreApi = {
  async createStore(
    payload: {
      name: string;
      phone: string;
      ownerId?: string;
      type?: string;
      settings?: Record<string, unknown>;
    },
    auth?: CoreApiAuthContext
  ) {
    const res = await apiRequest<{ success: boolean; store: any }>(
      '/api/v1/stores',
      { method: 'POST', body: JSON.stringify(payload) },
      auth
    );
    return res.store;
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
    payload: { name: string; phone: string; balance?: number; status?: string },
    auth?: CoreApiAuthContext
  ) {
    const res = await apiRequest<{ success: boolean; customer: any }>(
      `/api/v1/stores/${encodeURIComponent(storeId)}/customers`,
      { method: 'POST', body: JSON.stringify(payload) },
      auth
    );
    return res.customer;
  },

  async listLedger(storeId: string, limit = 100, auth?: CoreApiAuthContext) {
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
      confidence?: number;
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

  async ingestEvent(
    payload: {
      type: string;
      source?: string;
      payload: Record<string, unknown>;
      metadata?: Record<string, unknown>;
    },
    auth?: CoreApiAuthContext
  ) {
    return apiRequest<{ success: boolean }>(
      '/api/v1/integration/events',
      { method: 'POST', body: JSON.stringify(payload) },
      auth
    );
  },
};
