'use strict';

const permissionsData = require('../permissions.json');

const ROLES = Object.freeze([
  'super_admin',
  'sales_rep',
  'delivery_lead',
  'finance',
  'client',
]);

const USER_STATUSES = Object.freeze([
  'active',
  'pending',
  'suspended',
  'revoked',
]);

const PERMISSION_MATRIX = permissionsData.matrix;
const LEGACY_ROLE_MAP = permissionsData.legacyRoleMap;
const PROTECTED_USER_FIELDS = Object.freeze(permissionsData.protectedUserFields);

function isValidRole(role) {
  return typeof role === 'string' && ROLES.includes(role);
}

function isActiveStatus(status) {
  return status === 'active';
}

function normalizeRole(role) {
  if (typeof role !== 'string') return null;
  const key = role.trim().toLowerCase();
  if (isValidRole(key)) return key;
  return LEGACY_ROLE_MAP[key] || null;
}

function hasPermission(role, permission) {
  if (!isValidRole(role)) return false;
  return PERMISSION_MATRIX[role].permissions.includes(permission);
}

function hasAnyRole(role, allowedRoles) {
  if (!isValidRole(role)) return false;
  return Array.isArray(allowedRoles) && allowedRoles.includes(role);
}

function canAccessTenant(claims, targetShopId) {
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

function extractClaims(tokenPayload) {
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

function evaluateAuthorization(claims, options = {}) {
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

module.exports = {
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
