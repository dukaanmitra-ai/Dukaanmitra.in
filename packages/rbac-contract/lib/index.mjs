export const ROLES = Object.freeze([
  'super_admin',
  'sales_rep',
  'delivery_lead',
  'finance',
  'client',
]);

export const USER_STATUSES = Object.freeze([
  'active',
  'pending',
  'suspended',
  'revoked',
]);

export const LEGACY_ROLE_MAP = Object.freeze({
  superadmin: 'super_admin',
  super_admin: 'super_admin',
  franchise_admin: 'sales_rep',
  staff: 'sales_rep',
  sales_rep: 'sales_rep',
  delivery_lead: 'delivery_lead',
  manager: 'finance',
  finance: 'finance',
  owner: 'client',
  merchant: 'client',
  client: 'client',
});

export const PROTECTED_USER_FIELDS = Object.freeze([
  'role',
  'status',
  'shopId',
  'shop_id',
  'sessionRevokedAt',
]);

export const PERMISSION_MATRIX = Object.freeze({
  super_admin: {
    crossTenant: true,
    permissions: [
      'admin:dashboard',
      'users:manage',
      'claims:sync',
      'audit:read',
      'metrics:read',
      'shop:read',
      'shop:write',
      'shop:delete',
      'khata:read',
      'khata:write',
      'ledger:read',
      'ledger:create',
      'ledger:approve',
      'finance:read',
      'finance:write',
      'orders:read',
      'orders:write',
      'delivery:read',
      'delivery:write',
      'inventory:read',
      'inventory:write',
      'customers:read',
      'customers:write',
      'knowledge:read',
      'knowledge:write',
      'memory:read',
      'memory:write',
      'ai:command',
      'ai:approve',
    ],
  },
  sales_rep: {
    crossTenant: false,
    permissions: [
      'shop:read',
      'khata:read',
      'ledger:read',
      'ledger:create',
      'orders:read',
      'orders:write',
      'inventory:read',
      'inventory:write',
      'customers:read',
      'customers:write',
      'knowledge:read',
      'knowledge:write',
      'memory:read',
      'memory:write',
      'ai:command',
    ],
  },
  delivery_lead: {
    crossTenant: false,
    permissions: [
      'shop:read',
      'orders:read',
      'orders:write',
      'delivery:read',
      'delivery:write',
      'inventory:read',
      'customers:read',
      'ai:command',
    ],
  },
  finance: {
    crossTenant: false,
    permissions: [
      'audit:read',
      'metrics:read',
      'shop:read',
      'khata:read',
      'khata:write',
      'ledger:read',
      'ledger:create',
      'ledger:approve',
      'finance:read',
      'finance:write',
      'orders:read',
      'customers:read',
      'memory:read',
      'ai:command',
      'ai:approve',
    ],
  },
  client: {
    crossTenant: false,
    permissions: [
      'shop:read',
      'khata:read',
      'ledger:read',
      'orders:read',
      'orders:write',
      'inventory:read',
      'inventory:write',
      'customers:read',
      'customers:write',
      'knowledge:read',
      'memory:read',
      'memory:write',
      'ai:command',
      'ai:approve',
    ],
  },
});

export function isValidRole(role) {
  return typeof role === 'string' && ROLES.includes(role);
}

export function isActiveStatus(status) {
  return status === 'active';
}

export function normalizeRole(role) {
  if (typeof role !== 'string') return null;
  const key = role.trim().toLowerCase();
  if (isValidRole(key)) return key;
  return LEGACY_ROLE_MAP[key] || null;
}

export function hasPermission(role, permission) {
  if (!isValidRole(role)) return false;
  return PERMISSION_MATRIX[role].permissions.includes(permission);
}

export function hasAnyRole(role, allowedRoles) {
  if (!isValidRole(role)) return false;
  return Array.isArray(allowedRoles) && allowedRoles.includes(role);
}

export function canAccessTenant(claims, targetShopId) {
  if (!claims || !isValidRole(claims.role) || !isActiveStatus(claims.status)) {
    return false;
  }
  if (PERMISSION_MATRIX[claims.role].crossTenant) {
    return true;
  }
  if (!targetShopId || !claims.shop_id) {
    return false;
  }
  return claims.shop_id === targetShopId;
}

export function extractClaims(tokenPayload) {
  if (!tokenPayload || typeof tokenPayload !== 'object') return null;
  const rawRole = tokenPayload.role;
  const role = isValidRole(rawRole) ? rawRole : null;
  if (!role) return null;

  const rawStatus = tokenPayload.status;
  const status =
    typeof rawStatus === 'string' && USER_STATUSES.includes(rawStatus)
      ? rawStatus
      : 'suspended';

  const rawShopId = tokenPayload.shop_id ?? tokenPayload.shopId ?? null;
  const shop_id =
    typeof rawShopId === 'string' && rawShopId.trim().length > 0
      ? rawShopId.trim()
      : null;

  return {
    uid:
      typeof tokenPayload.uid === 'string'
        ? tokenPayload.uid
        : typeof tokenPayload.sub === 'string'
        ? tokenPayload.sub
        : undefined,
    email: typeof tokenPayload.email === 'string' ? tokenPayload.email : undefined,
    email_verified: tokenPayload.email_verified === true,
    role,
    shop_id,
    status,
    auth_time:
      typeof tokenPayload.auth_time === 'number'
        ? tokenPayload.auth_time
        : undefined,
  };
}

export function evaluateAuthorization(claims, options = {}) {
  if (!claims) {
    return {
      allowed: false,
      statusCode: 401,
      code: 'UNAUTHENTICATED',
      reason: 'Missing or unverified authentication claims',
    };
  }
  if (!isValidRole(claims.role)) {
    return {
      allowed: false,
      statusCode: 403,
      code: 'INVALID_ROLE',
      reason: `Unrecognized role '${String(claims.role)}'`,
    };
  }
  if (!isActiveStatus(claims.status)) {
    return {
      allowed: false,
      statusCode: 403,
      code: 'ACCOUNT_INACTIVE',
      reason: `Account status '${claims.status}' is not active`,
    };
  }
  if (options.allowedRoles && !hasAnyRole(claims.role, options.allowedRoles)) {
    return {
      allowed: false,
      statusCode: 403,
      code: 'ROLE_DENIED',
      reason: `Role '${claims.role}' is not permitted for this resource`,
    };
  }
  if (options.permission && !hasPermission(claims.role, options.permission)) {
    return {
      allowed: false,
      statusCode: 403,
      code: 'PERMISSION_DENIED',
      reason: `Role '${claims.role}' lacks permission '${options.permission}'`,
    };
  }
  if (options.shopId && !canAccessTenant(claims, options.shopId)) {
    return {
      allowed: false,
      statusCode: 403,
      code: 'CROSS_TENANT_DENIED',
      reason: `Role '${claims.role}' cannot access tenant '${options.shopId}'`,
    };
  }
  return { allowed: true, statusCode: 200, code: 'OK' };
}

export default {
  ROLES,
  USER_STATUSES,
  PERMISSION_MATRIX,
  LEGACY_ROLE_MAP,
  PROTECTED_USER_FIELDS,
  isValidRole,
  isActiveStatus,
  normalizeRole,
  hasPermission,
  hasAnyRole,
  canAccessTenant,
  extractClaims,
  evaluateAuthorization,
};
