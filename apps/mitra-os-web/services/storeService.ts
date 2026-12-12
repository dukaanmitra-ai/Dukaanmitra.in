import { Transaction, Customer as CustomerType, ParsedTransaction } from "../types";

export interface StoreRecord {
  id: string;
  name: string;
  phone: string;
  ownerId?: string | null;
  ownerUid?: string;
  whatsappNumber?: string;
  status?: string;
  totalSales: number;
  totalUdhaar: number;
  mrr?: number;
  createdAt?: string | { toMillis?: () => number } | null;
}

export interface PlatformKpis {
  totalStores: number;
  activeStores?: number;
  totalSales: number;
  totalUdhaar: number;
  totalMrr?: number;
}

export interface StoresPageResult {
  stores: StoreRecord[];
  hasNextPage: boolean;
  nextCursor: string | null;
}

export interface RecordTransactionInput {
  customerPhone: string;
  customerName?: string;
  entryType: "credit" | "payment" | "sale";
  amount: number;
  item?: string;
  notes?: string;
  idempotencyKey?: string;
}

export interface StoreApiAuthOptions {
  token?: string;
  serviceToken?: string;
  actorId?: string;
  actorRole?: "super_admin" | "sales_rep" | "delivery_lead" | "finance" | "client";
  storeId?: string;
}

export function getCoreEngineApiUrl(): string {
  const configured =
    (typeof import.meta !== "undefined" &&
      (import.meta as unknown as { env?: Record<string, string | undefined> }).env
        ?.VITE_API_URL) ||
    "http://localhost:3000";
  return configured.replace(/\/+$/, "");
}

function buildAuthHeaders(auth: StoreApiAuthOptions = {}): Record<string, string> {
  const env =
    typeof import.meta !== "undefined"
      ? (import.meta as unknown as { env?: Record<string, string | undefined> }).env
      : undefined;

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };

  const bearer =
    auth.token ||
    (typeof window !== "undefined" ? window.localStorage?.getItem("dm_auth_token") || "" : "");
  const serviceToken = auth.serviceToken || env?.VITE_CORE_ENGINE_SERVICE_TOKEN || "";

  if (bearer) {
    headers["Authorization"] = `Bearer ${bearer}`;
  } else if (serviceToken) {
    headers["X-Service-Token"] = serviceToken;
  }

  headers["X-Actor-Id"] = auth.actorId || "mitra-os-web";
  headers["X-Actor-Role"] = auth.actorRole || "client";
  if (auth.storeId) {
    headers["X-Store-Id"] = auth.storeId;
  }

  return headers;
}

interface FetchOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

async function requestJson<T>(
  path: string,
  init: FetchOptions = {},
  auth: StoreApiAuthOptions = {},
): Promise<T> {
  const url = `${getCoreEngineApiUrl()}${path}`;
  const response = await fetch(url, {
    ...init,
    headers: {
      ...buildAuthHeaders(auth),
      ...(init.headers || {}),
    },
  });

  const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok || payload.success === false) {
    const message =
      (typeof payload.error === "string" && payload.error) ||
      `Core Engine request failed (${response.status})`;
    throw new Error(message);
  }
  return payload as T;
}

function normalizeStore(raw: Record<string, unknown>): StoreRecord {
  const phone = String(raw.phone || raw.whatsappNumber || "");
  return {
    id: String(raw.id || ""),
    name: String(raw.name || "Unnamed Store"),
    phone,
    ownerId: (raw.ownerId as string | null) ?? null,
    ownerUid: String(raw.ownerId || raw.ownerUid || ""),
    whatsappNumber: phone,
    status: String(raw.status || "active"),
    totalSales: Number(raw.totalSales ?? 0),
    totalUdhaar: Number(raw.totalUdhaar ?? 0),
    mrr: Number(raw.mrr ?? 0),
    createdAt: (raw.createdAt as string | null) ?? null,
  };
}

function normalizeTransaction(raw: Record<string, unknown>): Transaction {
  const entryType = String(raw.entryType || raw.type || "sale");
  const mappedType: Transaction["type"] =
    entryType === "credit" ? "udhaar" : entryType === "payment" ? "payment" : "sale";
  const createdAtStr = typeof raw.createdAt === "string" ? raw.createdAt : "";
  const ts = createdAtStr ? Date.parse(createdAtStr) : Number(raw.timestamp || 0);

  return {
    id: String(raw.id || ""),
    type: mappedType,
    amount: Number(raw.amount ?? 0),
    items: String(raw.item || raw.items || raw.notes || "Saman"),
    date: createdAtStr ? new Date(createdAtStr).toLocaleString() : String(raw.date || ""),
    timestamp: Number.isFinite(ts) ? ts : 0,
    customerName: String(raw.customerName || ""),
    customerPhone: String(raw.customerPhone || ""),
  };
}

function normalizeCustomer(raw: Record<string, unknown>): CustomerType {
  return {
    phone: String(raw.phone || ""),
    name: String(raw.name || "Grahak"),
    totalLTV: Number(raw.totalSales ?? raw.totalLTV ?? 0),
    balance: Number(raw.balance ?? 0),
    lastSeen: String(raw.lastOrderAt || raw.lastSeen || ""),
  };
}

export async function fetchStore(
  storeId: string,
  auth: StoreApiAuthOptions = {},
): Promise<StoreRecord | null> {
  const res = await requestJson<{ store?: Record<string, unknown> }>(
    `/api/v1/stores/${encodeURIComponent(storeId)}`,
    { method: "GET" },
    { ...auth, storeId },
  );
  return res.store ? normalizeStore(res.store) : null;
}

export async function fetchStoreTransactions(
  storeId: string,
  limit: number = 10,
  auth: StoreApiAuthOptions = {},
): Promise<Transaction[]> {
  const res = await requestJson<{ entries?: Record<string, unknown>[] }>(
    `/api/v1/stores/${encodeURIComponent(storeId)}/ledger?limit=${limit}`,
    { method: "GET" },
    { ...auth, storeId },
  );
  const txs = (res.entries || []).map(normalizeTransaction);
  txs.sort((a, b) => Number(b.timestamp || 0) - Number(a.timestamp || 0));
  return txs;
}

export async function fetchStoreCustomers(
  storeId: string,
  options: { minBalance?: number; limit?: number } = {},
  auth: StoreApiAuthOptions = {},
): Promise<CustomerType[]> {
  const params = new URLSearchParams();
  params.set("limit", String(options.limit ?? 10));
  if (typeof options.minBalance === "number") {
    params.set("minBalance", String(options.minBalance));
  }
  const res = await requestJson<{ customers?: Record<string, unknown>[] }>(
    `/api/v1/stores/${encodeURIComponent(storeId)}/customers?${params.toString()}`,
    { method: "GET" },
    { ...auth, storeId },
  );
  const customers = (res.customers || []).map(normalizeCustomer);
  customers.sort((a, b) => b.balance - a.balance);
  return customers;
}

export async function recordStoreTransaction(
  storeId: string,
  input: RecordTransactionInput,
  auth: StoreApiAuthOptions = {},
): Promise<{ entryId: string; duplicate: boolean }> {
  const idempotencyKey =
    input.idempotencyKey ||
    `mitraos:${storeId}:${input.customerPhone}:${input.entryType}:${Date.now()}`;

  const res = await requestJson<{
    entry?: { id: string };
    duplicate?: boolean;
  }>(
    `/api/v1/stores/${encodeURIComponent(storeId)}/ledger`,
    {
      method: "POST",
      headers: {
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify({
        ...input,
        source: "APP",
        idempotencyKey,
      }),
    },
    { ...auth, storeId },
  );

  return {
    entryId: res.entry?.id || "",
    duplicate: Boolean(res.duplicate),
  };
}

export async function fetchStoresPage(
  options: { cursor?: string | null; limit?: number; search?: string } = {},
  auth: StoreApiAuthOptions = {},
): Promise<StoresPageResult> {
  const params = new URLSearchParams();
  params.set("limit", String(options.limit ?? 50));
  if (options.cursor) params.set("cursor", options.cursor);
  if (options.search) params.set("search", options.search);

  const res = await requestJson<{
    stores?: Record<string, unknown>[];
    hasNextPage?: boolean;
    nextCursor?: string | null;
  }>(
    `/api/v1/stores?${params.toString()}`,
    { method: "GET" },
    { actorRole: "super_admin", ...auth },
  );

  return {
    stores: (res.stores || []).map(normalizeStore),
    hasNextPage: Boolean(res.hasNextPage),
    nextCursor: res.nextCursor ?? null,
  };
}

export async function fetchPlatformMrrSummary(
  auth: StoreApiAuthOptions = {},
): Promise<PlatformKpis> {
  const res = await requestJson<{ summary?: PlatformKpis }>(
    `/api/v1/analytics/mrr`,
    { method: "GET" },
    { actorRole: "super_admin", ...auth },
  );

  return {
    totalStores: Number(res.summary?.totalStores ?? 0),
    activeStores: Number(res.summary?.activeStores ?? 0),
    totalSales: Number(res.summary?.totalSales ?? 0),
    totalUdhaar: Number(res.summary?.totalUdhaar ?? 0),
    totalMrr: Number(res.summary?.totalMrr ?? 0),
  };
}

export async function onboardStore(
  input: {
    name: string;
    phone: string;
    ownerId?: string;
    type?: "retail" | "services" | "hybrid";
    templateKey?: string;
  },
  auth: StoreApiAuthOptions = {},
): Promise<StoreRecord> {
  const res = await requestJson<{ store: Record<string, unknown> }>(
    `/api/v1/stores`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
    { actorRole: "client", ...auth },
  );
  return normalizeStore(res.store);
}

export async function logTransaction(
  storeId: string,
  parsed: ParsedTransaction,
  auth: StoreApiAuthOptions = {},
): Promise<{ entryId: string; duplicate: boolean }> {
  const entryType: RecordTransactionInput["entryType"] =
    parsed.type === "udhaar"
      ? "credit"
      : parsed.type === "payment"
        ? "payment"
        : "sale";
  const itemText =
    "items" in parsed && parsed.items ? parsed.items : parsed.description || "";

  return recordStoreTransaction(
    storeId,
    {
      customerPhone: parsed.customerName || "walk-in",
      customerName: parsed.customerName || "",
      entryType,
      amount: parsed.amount,
      item: itemText,
      notes: parsed.description || itemText,
    },
    auth,
  );
}
