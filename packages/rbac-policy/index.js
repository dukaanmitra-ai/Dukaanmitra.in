'use strict';

const policy = require('./policy.json');

const CANONICAL_ROLES = Object.freeze([...policy.roles]);
const CANONICAL_ROLE_SET = new Set(CANONICAL_ROLES);
const MAX_CUSTOM_CLAIMS_BYTES = policy.customClaims.maxPayloadBytes || 1000;
const MAX_INLINE_TENANT_IDS = policy.customClaims.maxInlineTenantIds || 20;
const MAX_INLINE_TERRITORY_IDS = policy.customClaims.maxInlineTerritoryIds || 10;

function isCanonicalRole(role) {
  return typeof role === 'string' && CANONICAL_ROLE_SET.has(role);
}

function hasPermission(surface, action, role) {
  if (!isCanonicalRole(role)) return false;
  const surfaceMatrix = policy.surfaces && policy.surfaces[surface];
  if (!surfaceMatrix) return false;
  const allowedRoles = surfaceMatrix[action];
  if (!Array.isArray(allowedRoles)) return false;
  return allowedRoles.includes(role);
}

function toEpochSeconds(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 1e12 ? Math.floor(value / 1000) : Math.floor(value);
  }
  if (typeof value === 'string' && value.trim()) {
    const asNum = Number(value);
    if (Number.isFinite(asNum)) {
      return asNum > 1e12 ? Math.floor(asNum / 1000) : Math.floor(asNum);
    }
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) {
      return Math.floor(parsed / 1000);
    }
    return null;
  }
  if (typeof value === 'object') {
    if (typeof value.seconds === 'number') {
      return Math.floor(value.seconds);
    }
    if (typeof value._seconds === 'number') {
      return Math.floor(value._seconds);
    }
    if (typeof value.toMillis === 'function') {
      return Math.floor(value.toMillis() / 1000);
    }
    if (value instanceof Date) {
      return Math.floor(value.getTime() / 1000);
    }
  }
  return null;
}

function isSessionRevoked(tokenTimestampSeconds, sessionRevokedAt) {
  const revokedSec = toEpochSeconds(sessionRevokedAt);
  if (revokedSec === null) return false;
  const tokenSec = toEpochSeconds(tokenTimestampSeconds);
  if (tokenSec === null) return true;
  return tokenSec < revokedSec;
}

function buildCustomClaimsPayload(input) {
  if (!isCanonicalRole(input.role)) {
    throw new Error(`Invalid RBAC role: ${String(input.role)}`);
  }

  const sessionRevokedAt =
    toEpochSeconds(input.sessionRevokedAt) ?? Math.floor(Date.now() / 1000);

  const uniqueTenants = Array.from(
    new Set(
      (Array.isArray(input.tenantIds) ? input.tenantIds : [])
        .filter((id) => typeof id === 'string' && id.trim().length > 0)
        .map((id) => id.trim())
    )
  );

  const uniqueTerritories = Array.from(
    new Set(
      (Array.isArray(input.territoryIds) ? input.territoryIds : [])
        .filter((id) => typeof id === 'string' && id.trim().length > 0)
        .map((id) => id.trim())
    )
  ).slice(0, MAX_INLINE_TERRITORY_IDS);

  const claims = {
    role: input.role,
    sessionRevokedAt,
  };

  if (uniqueTerritories.length > 0) {
    claims.territoryIds = uniqueTerritories;
  }

  if (uniqueTenants.length > MAX_INLINE_TENANT_IDS) {
    claims.tenantLookupRequired = true;
  } else if (uniqueTenants.length > 0) {
    claims.tenantIds = uniqueTenants;
  }

  if (Buffer.byteLength(JSON.stringify(claims), 'utf8') > MAX_CUSTOM_CLAIMS_BYTES) {
    delete claims.tenantIds;
    claims.tenantLookupRequired = true;
  }

  if (Buffer.byteLength(JSON.stringify(claims), 'utf8') > MAX_CUSTOM_CLAIMS_BYTES) {
    delete claims.territoryIds;
    claims.tenantLookupRequired = true;
  }

  return claims;
}

module.exports = {
  RBAC_POLICY: policy,
  CANONICAL_ROLES,
  MAX_CUSTOM_CLAIMS_BYTES,
  MAX_INLINE_TENANT_IDS,
  isCanonicalRole,
  hasPermission,
  toEpochSeconds,
  isSessionRevoked,
  buildCustomClaimsPayload,
};
