const CANONICAL_ROLES = [
    'super_admin',
    'sales_rep',
    'delivery_lead',
    'finance',
    'client',
];
const ACCOUNT_STATUSES = ['active', 'pending', 'suspended'];
const INTERNAL_ROLES = [
    'super_admin',
    'sales_rep',
    'delivery_lead',
    'finance',
];
const MAX_CUSTOM_CLAIMS_BYTES = 1000;
const ROLE_PERMISSIONS = {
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
const LEGACY_ROLE_MAP = {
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
const CANONICAL_TO_PRISMA = {
    super_admin: 'SUPER_ADMIN',
    sales_rep: 'SALES_REP',
    delivery_lead: 'DELIVERY_LEAD',
    finance: 'FINANCE',
    client: 'CLIENT',
};
const PRISMA_TO_CANONICAL = {
    SUPER_ADMIN: 'super_admin',
    SALES_REP: 'sales_rep',
    DELIVERY_LEAD: 'delivery_lead',
    FINANCE: 'finance',
    CLIENT: 'client',
};
function isCanonicalRole(value) {
    return typeof value === 'string' && CANONICAL_ROLES.includes(value);
}
function isAccountStatus(value) {
    return typeof value === 'string' && ACCOUNT_STATUSES.includes(value);
}
function normalizeRole(value, options = {}) {
    if (typeof value !== 'string')
        return null;
    const trimmed = value.trim().toLowerCase();
    if (isCanonicalRole(trimmed)) {
        return trimmed;
    }
    if (options.allowLegacy && Object.prototype.hasOwnProperty.call(LEGACY_ROLE_MAP, trimmed)) {
        return LEGACY_ROLE_MAP[trimmed];
    }
    return null;
}
function isInternalRole(role) {
    return !!role && INTERNAL_ROLES.includes(role);
}
function hasPermission(role, permission) {
    if (!role || !isCanonicalRole(role))
        return false;
    return ROLE_PERMISSIONS[role].includes(permission);
}
function hasAnyRole(role, allowedRoles) {
    if (!role || !isCanonicalRole(role))
        return false;
    return allowedRoles.includes(role);
}
function toPrismaUserRole(role) {
    return CANONICAL_TO_PRISMA[role];
}
function fromPrismaUserRole(role) {
    return PRISMA_TO_CANONICAL[role];
}
/**
 * Builds a compact Firebase custom claims object containing only role, status, and optional shopId,
 * enforcing Firebase's 1,000-byte custom claim payload guardrail.
 */
function buildCustomClaims(input) {
    if (!isCanonicalRole(input.role)) {
        throw new Error(`Invalid canonical role: ${String(input.role)}`);
    }
    if (!isAccountStatus(input.status)) {
        throw new Error(`Invalid account status: ${String(input.status)}`);
    }
    const claims = {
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

module.exports = {
  CANONICAL_ROLES,
  ACCOUNT_STATUSES,
  INTERNAL_ROLES,
  MAX_CUSTOM_CLAIMS_BYTES,
  ROLE_PERMISSIONS,
  LEGACY_ROLE_MAP,
  isCanonicalRole,
  isAccountStatus,
  normalizeRole,
  isInternalRole,
  hasPermission,
  hasAnyRole,
  toPrismaUserRole,
  fromPrismaUserRole,
  buildCustomClaims,
};
