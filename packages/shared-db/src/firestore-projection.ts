/**
 * Cloud Firestore Real-Time Web Client Projection Contracts
 *
 * Architectural Contract:
 * - PostgreSQL is the single canonical relational source of truth for all
 *   merchant, customer, product, and ledger records.
 * - Cloud Firestore (project `mvp1-aafa3`) is strictly restricted to real-time
 *   web client projections synchronized from canonical PostgreSQL events under
 *   the unified `users/{uid}` and `shops/{shopId}` collection hierarchy.
 * - Legacy `stores`, `admins`, `merchants`, and `memory_*` collections are deprecated.
 */

export const CANONICAL_FIRESTORE_COLLECTIONS = {
  USERS: 'users',
  SHOPS: 'shops',
  SHOP_CUSTOMERS: 'customers',
  SHOP_LEDGER: 'ledger',
  SHOP_INSIGHTS: 'insights',
} as const;

export interface FirestoreUserProjection {
  uid: string;
  email: string;
  displayName?: string | null;
  role: 'super_admin' | 'franchise_admin' | 'owner' | 'staff';
  status: 'active' | 'suspended' | 'disabled';
  shopId: string | null;
  sessionRevokedAt?: string | null;
  updated_at: string;
}

export interface FirestoreShopProjection {
  id: string;
  owner_id: string;
  name: string;
  phone: string;
  status: 'active' | 'locked' | 'suspended' | 'cancelled' | 'integrity_lock';
  updated_at: string;
}

export interface FirestoreCustomerProjection {
  shop_id: string;
  phone: string;
  name: string;
  totalUdhaar: number;
  total_spent: number;
  visit_count: number;
  updated_at: string;
}

export interface FirestoreLedgerProjection {
  id: string;
  shop_id: string;
  customerPhone: string;
  customerName?: string;
  amount: number;
  type: 'credit' | 'payment';
  item?: string;
  source: 'app' | 'manual' | 'app-ai';
  correlationId?: string;
  createdAt: string;
}

export function buildShopCustomerPath(shopId: string, customerId: string): string {
  return `${CANONICAL_FIRESTORE_COLLECTIONS.SHOPS}/${shopId}/${CANONICAL_FIRESTORE_COLLECTIONS.SHOP_CUSTOMERS}/${customerId}`;
}

export function buildShopLedgerPath(shopId: string, ledgerId: string): string {
  return `${CANONICAL_FIRESTORE_COLLECTIONS.SHOPS}/${shopId}/${CANONICAL_FIRESTORE_COLLECTIONS.SHOP_LEDGER}/${ledgerId}`;
}

export function buildUserProjectionPath(uid: string): string {
  return `${CANONICAL_FIRESTORE_COLLECTIONS.USERS}/${uid}`;
}
