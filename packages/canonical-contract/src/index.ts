/**
 * Canonical Domain Contract for DukaanMitra
 *
 * Single source of truth for field names, ID formats (cuid), RBAC roles,
 * and payload shapes shared across core-engine, mitra-os-web, dukaan-in-next,
 * ai-services, and Dukaanmitra.in_App.
 */

export const CANONICAL_ROLES = [
  'SUPER_ADMIN',
  'STORE_OWNER',
  'STORE_MANAGER',
  'STAFF',
  'VIEWER',
] as const;

export type CanonicalRole = (typeof CANONICAL_ROLES)[number];

export const ROLE_PRIORITY: Record<CanonicalRole, number> = {
  VIEWER: 1,
  STAFF: 2,
  STORE_MANAGER: 3,
  STORE_OWNER: 4,
  SUPER_ADMIN: 5,
};

const LEGACY_ROLE_MAP: Record<string, CanonicalRole> = {
  super_admin: 'SUPER_ADMIN',
  superadmin: 'SUPER_ADMIN',
  admin: 'SUPER_ADMIN',
  store_owner: 'STORE_OWNER',
  owner: 'STORE_OWNER',
  merchant: 'STORE_OWNER',
  store_manager: 'STORE_MANAGER',
  manager: 'STORE_MANAGER',
  staff: 'STAFF',
  cashier: 'STAFF',
  viewer: 'VIEWER',
};

export function normalizeRole(role?: string | null): CanonicalRole | null {
  if (!role) return null;
  const key = role.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return LEGACY_ROLE_MAP[key] ?? null;
}

export type LedgerTransactionType = 'SALE' | 'UDHAAR' | 'PAYMENT' | 'REFUND';
export type StockMovementType = 'PURCHASE_IN' | 'SALE_OUT' | 'ADJUSTMENT' | 'RETURN' | 'OPENING';
export type RecordSource = 'APP' | 'WHATSAPP' | 'VOICE' | 'OCR' | 'PHOTO' | 'POS' | 'AI' | 'SYSTEM' | 'IMPORT';

export interface CanonicalStore {
  id: string;
  name: string;
  phone: string;
  ownerId?: string | null;
  templateId?: string | null;
  type: string;
  address?: string | null;
  gstin?: string | null;
  currency: string;
  settings?: Record<string, unknown> | null;
  isActive: boolean;
  totalSales?: number;
  totalUdhaar?: number;
  onboardedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CanonicalCustomer {
  id: string;
  storeId?: string | null;
  phone: string;
  name?: string | null;
  balance: number;
  totalSales: number;
  totalOrders: number;
  lastOrderAt?: string | null;
  lastPaymentAt?: string | null;
  preferredMode?: string | null;
  averageOrderValue: number;
  status: string;
  isActive: boolean;
  metadata?: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

export interface CanonicalLedgerLineItem {
  id?: string;
  productId: string;
  sku?: string;
  name?: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
}

export interface CanonicalLedgerTransaction {
  id: string;
  storeId: string;
  customerId?: string | null;
  customerPhone?: string | null;
  customerName?: string | null;
  type: LedgerTransactionType;
  amount: number;
  mode: string;
  source: string;
  note?: string | null;
  actorId?: string | null;
  confidence?: number | null;
  eventId?: string | null;
  items?: CanonicalLedgerLineItem[];
  metadata?: Record<string, unknown> | null;
  createdAt: string;
}

export interface CanonicalProduct {
  id: string;
  storeId: string;
  sku: string;
  name: string;
  hsn?: string | null;
  category?: string | null;
  unit: string;
  packSize: number;
  costPrice: number;
  sellPrice: number;
  taxRate: number;
  openingStock: number;
  currentStock: number;
  lowStockAlert: number;
  barcode?: string | null;
  imageUrl?: string | null;
  isService: boolean;
  source: string;
  isActive: boolean;
  metadata?: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

export interface CanonicalStockMovement {
  id: string;
  storeId: string;
  productId?: string | null;
  type: StockMovementType;
  quantity: number;
  balance?: number | null;
  refType?: string | null;
  refId?: string | null;
  actorId?: string | null;
  source: string;
  note?: string | null;
  createdAt: string;
}

export interface CanonicalAuditLog {
  id: string;
  storeId?: string | null;
  actorId?: string | null;
  actorRole?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  details?: Record<string, unknown> | null;
  createdAt: string;
}
