export const CANONICAL_ROLES = [
  'super_admin',
  'sales_rep',
  'delivery_lead',
  'finance',
  'client',
] as const;

export type CanonicalRole = (typeof CANONICAL_ROLES)[number];

export const ACCOUNT_STATUSES = ['active', 'pending', 'suspended'] as const;

export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

export const INTERNAL_ROLES: readonly CanonicalRole[] = [
  'super_admin',
  'sales_rep',
  'delivery_lead',
  'finance',
] as const;

export const MAX_CUSTOM_CLAIMS_BYTES = 1000;

export interface FirebaseCustomClaims {
  role: CanonicalRole;
  status: AccountStatus;
  shopId?: string;
}

export type Permission =
  | 'users:read'
  | 'users:manage_roles'
  | 'users:manage_status'
  | 'shops:read_all'
  | 'shops:read_own'
  | 'shops:create'
  | 'shops:update_all'
  | 'shops:update_own'
  | 'shops:delete'
  | 'inventory:read'
  | 'inventory:write'
  | 'sales:read'
  | 'sales:write'
  | 'ledger:read'
  | 'ledger:write'
  | 'orders:read'
  | 'orders:manage_fulfillment'
  | 'finance:reconcile'
  | 'audit_logs:read'
  | 'metrics:read'
  | 'seo_dashboard:access'
  | 'admin_console:access'
  | 'engineering_bible:access'
  | 'knowledge:read'
  | 'knowledge:write'
  | 'agent:command'
  | 'agent:confirm';

export const ROLE_PERMISSIONS: Readonly<Record<CanonicalRole, readonly Permission[]>> = {
  super_admin: [
    'users:read',
    'users:manage_roles',
    'users:manage_status',
    'shops:read_all',
    'shops:read_own',
    'shops:create',
    'shops:update_all',
    'shops:update_own',
    'shops:delete',
    'inventory:read',
    'inventory:write',
    'sales:read',
    'sales:write',
    'ledger:read',
    'ledger:write',
    'orders:read',
    'orders:manage_fulfillment',
    'finance:reconcile',
    'audit_logs:read',
    'metrics:read',
    'seo_dashboard:access',
    'admin_console:access',
    'engineering_bible:access',
    'knowledge:read',
    'knowledge:write',
    'agent:command',
    'agent:confirm',
  ],
  sales_rep: [
    'users:read',
    'shops:read_all',
    'shops:create',
    'shops:update_all',
    'inventory:read',
    'sales:read',
    'metrics:read',
    'seo_dashboard:access',
    'knowledge:read',
  ],
  delivery_lead: [
    'shops:read_all',
    'inventory:read',
    'orders:read',
    'orders:manage_fulfillment',
    'knowledge:read',
  ],
  finance: [
    'users:read',
    'shops:read_all',
    'sales:read',
    'ledger:read',
    'orders:read',
    'finance:reconcile',
    'audit_logs:read',
    'metrics:read',
    'knowledge:read',
  ],
  client: [
    'shops:read_own',
    'shops:update_own',
    'inventory:read',
    'inventory:write',
    'sales:read',
    'sales:write',
    'ledger:read',
    'ledger:write',
    'orders:read',
    'knowledge:read',
    'knowledge:write',
    'agent:command',
    'agent:confirm',
  ],
};

/**
 * Deterministic migration map from legacy role strings to canonical five-tier roles.
 * Unknown values are NOT mapped and fail closed.
 */
export const LEGACY_ROLE_MAP: Readonly<Record<string, CanonicalRole>> = {
  super_admin: 'super_admin',
  superadmin: 'super_admin',
  sales_rep: 'sales_rep',
  franchise_admin: 'sales_rep',
  delivery_lead: 'delivery_lead',
  finance: 'finance',
  client: 'client',
  owner: 'client',
  merchant: 'client',
  manager: 'client',
  staff: 'client',
  viewer: 'client',
};

export type PrismaUserRole =
  | 'SUPER_ADMIN'
  | 'SALES_REP'
  | 'DELIVERY_LEAD'
  | 'FINANCE'
  | 'CLIENT';

const CANONICAL_TO_PRISMA: Readonly<Record<CanonicalRole, PrismaUserRole>> = {
  super_admin: 'SUPER_ADMIN',
  sales_rep: 'SALES_REP',
  delivery_lead: 'DELIVERY_LEAD',
  finance: 'FINANCE',
  client: 'CLIENT',
};

const PRISMA_TO_CANONICAL: Readonly<Record<PrismaUserRole, CanonicalRole>> = {
  SUPER_ADMIN: 'super_admin',
  SALES_REP: 'sales_rep',
  DELIVERY_LEAD: 'delivery_lead',
  FINANCE: 'finance',
  CLIENT: 'client',
};

export function isCanonicalRole(value: unknown): value is CanonicalRole {
  return typeof value === 'string' && (CANONICAL_ROLES as readonly string[]).includes(value);
}

export function isAccountStatus(value: unknown): value is AccountStatus {
  return typeof value === 'string' && (ACCOUNT_STATUSES as readonly string[]).includes(value);
}

export function normalizeRole(
  value: unknown,
  options: { allowLegacy?: boolean } = {}
): CanonicalRole | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  if (isCanonicalRole(trimmed)) {
    return trimmed;
  }
  if (options.allowLegacy && Object.prototype.hasOwnProperty.call(LEGACY_ROLE_MAP, trimmed)) {
    return LEGACY_ROLE_MAP[trimmed];
  }
  return null;
}

export function isInternalRole(role: CanonicalRole | null | undefined): boolean {
  return !!role && INTERNAL_ROLES.includes(role);
}

export function hasPermission(
  role: CanonicalRole | null | undefined,
  permission: Permission
): boolean {
  if (!role || !isCanonicalRole(role)) return false;
  return ROLE_PERMISSIONS[role].includes(permission);
}

export function hasAnyRole(
  role: CanonicalRole | null | undefined,
  allowedRoles: readonly CanonicalRole[]
): boolean {
  if (!role || !isCanonicalRole(role)) return false;
  return allowedRoles.includes(role);
}

export function toPrismaUserRole(role: CanonicalRole): PrismaUserRole {
  return CANONICAL_TO_PRISMA[role];
}

export function fromPrismaUserRole(role: PrismaUserRole): CanonicalRole {
  return PRISMA_TO_CANONICAL[role];
}

/**
 * Builds a compact Firebase custom claims object containing only role, status, and optional shopId,
 * enforcing Firebase's 1,000-byte custom claim payload guardrail.
 */
export function buildCustomClaims(input: {
  role: CanonicalRole;
  status: AccountStatus;
  shopId?: string | null;
}): FirebaseCustomClaims {
  if (!isCanonicalRole(input.role)) {
    throw new Error(`Invalid canonical role: ${String(input.role)}`);
  }
  if (!isAccountStatus(input.status)) {
    throw new Error(`Invalid account status: ${String(input.status)}`);
  }
  const claims: FirebaseCustomClaims = {
    role: input.role,
    status: input.status,
  };
  if (input.shopId && typeof input.shopId === 'string' && input.shopId.trim().length > 0) {
    claims.shopId = input.shopId.trim();
  }
  const byteLength = new TextEncoder().encode(JSON.stringify(claims)).length;
  if (byteLength >= MAX_CUSTOM_CLAIMS_BYTES) {
    throw new Error(`Custom claims payload (${byteLength} bytes) exceeds ${MAX_CUSTOM_CLAIMS_BYTES} bytes limit`);
  }
  return claims;
}
