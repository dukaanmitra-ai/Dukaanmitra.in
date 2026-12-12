import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

export type CanonicalRole =
  | 'super_admin'
  | 'sales_rep'
  | 'delivery_lead'
  | 'finance'
  | 'client';

export interface CustomClaimsPayload {
  role: CanonicalRole;
  tenantIds?: string[];
  territoryIds?: string[];
  tenantLookupRequired?: boolean;
  sessionRevokedAt: number;
}

interface RbacPolicyManifest {
  version: string;
  roles: CanonicalRole[];
  customClaims: {
    maxPayloadBytes: number;
    maxInlineTenantIds: number;
    maxInlineTerritoryIds: number;
    fields: string[];
  };
  surfaces: Record<string, Record<string, CanonicalRole[]>>;
}

function getModuleDir(): string {
  if (typeof __dirname !== 'undefined') {
    return __dirname;
  }
  return path.dirname(fileURLToPath(import.meta.url));
}

function loadPolicyManifest(): RbacPolicyManifest {
  const moduleDir = getModuleDir();
  const candidates = [
    path.resolve(process.cwd(), '../../packages/rbac-policy/policy.json'),
    path.resolve(process.cwd(), 'packages/rbac-policy/policy.json'),
    path.resolve(moduleDir, '../../../../../packages/rbac-policy/policy.json'),
    path.resolve(moduleDir, '../../../../../../packages/rbac-policy/policy.json'),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return JSON.parse(fs.readFileSync(candidate, 'utf8')) as RbacPolicyManifest;
    }
  }

  throw new Error('Unable to locate canonical packages/rbac-policy/policy.json');
}

export const RBAC_POLICY: RbacPolicyManifest = loadPolicyManifest();
export const CANONICAL_ROLES: readonly CanonicalRole[] = Object.freeze([...RBAC_POLICY.roles]);
const CANONICAL_ROLE_SET = new Set<string>(CANONICAL_ROLES);
const MAX_CUSTOM_CLAIMS_BYTES = RBAC_POLICY.customClaims.maxPayloadBytes || 1000;
const MAX_INLINE_TENANT_IDS = RBAC_POLICY.customClaims.maxInlineTenantIds || 20;
const MAX_INLINE_TERRITORY_IDS = RBAC_POLICY.customClaims.maxInlineTerritoryIds || 10;

export function isCanonicalRole(role: unknown): role is CanonicalRole {
  return typeof role === 'string' && CANONICAL_ROLE_SET.has(role);
}

export function hasDukaanPermission(action: string, role: unknown): boolean {
  if (!isCanonicalRole(role)) {
    return false;
  }
  const allowedRoles = RBAC_POLICY.surfaces['dukaan-in-next']?.[action];
  if (!Array.isArray(allowedRoles)) {
    return false;
  }
  return allowedRoles.includes(role);
}

export function toEpochSeconds(value: unknown): number | null {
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
    const obj = value as Record<string, unknown>;
    if (typeof obj.seconds === 'number') {
      return Math.floor(obj.seconds);
    }
    if (typeof obj._seconds === 'number') {
      return Math.floor(obj._seconds);
    }
    if (typeof obj.toMillis === 'function') {
      return Math.floor((obj.toMillis as () => number)() / 1000);
    }
    if (value instanceof Date) {
      return Math.floor(value.getTime() / 1000);
    }
  }
  return null;
}

export function isSessionRevoked(
  tokenTimestampSeconds: unknown,
  sessionRevokedAt: unknown
): boolean {
  const revokedSec = toEpochSeconds(sessionRevokedAt);
  if (revokedSec === null) return false;
  const tokenSec = toEpochSeconds(tokenTimestampSeconds);
  if (tokenSec === null) return true;
  return tokenSec < revokedSec;
}

export function hasShopAccess(
  role: CanonicalRole,
  targetShopId: string,
  options: {
    claimTenantIds?: unknown;
    profileTenantIds?: unknown;
    profileShopId?: unknown;
  }
): boolean {
  if (role === 'super_admin') {
    return true;
  }

  const allowedShops = new Set<string>();
  if (typeof options.profileShopId === 'string' && options.profileShopId.trim()) {
    allowedShops.add(options.profileShopId.trim());
  }
  if (Array.isArray(options.claimTenantIds)) {
    for (const id of options.claimTenantIds) {
      if (typeof id === 'string' && id.trim()) allowedShops.add(id.trim());
    }
  }
  if (Array.isArray(options.profileTenantIds)) {
    for (const id of options.profileTenantIds) {
      if (typeof id === 'string' && id.trim()) allowedShops.add(id.trim());
    }
  }

  return allowedShops.has(targetShopId);
}

export function buildCustomClaimsPayload(input: {
  role: CanonicalRole;
  tenantIds?: string[];
  territoryIds?: string[];
  sessionRevokedAt?: number | string | Date;
}): CustomClaimsPayload {
  if (!isCanonicalRole(input.role)) {
    throw new Error(`Invalid RBAC role: ${String(input.role)}`);
  }

  const sessionRevokedAt =
    toEpochSeconds(input.sessionRevokedAt) ?? Math.floor(Date.now() / 1000);

  const uniqueTenants = Array.from(
    new Set(
      (Array.isArray(input.tenantIds) ? input.tenantIds : [])
        .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
        .map((id) => id.trim())
    )
  );

  const uniqueTerritories = Array.from(
    new Set(
      (Array.isArray(input.territoryIds) ? input.territoryIds : [])
        .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
        .map((id) => id.trim())
    )
  ).slice(0, MAX_INLINE_TERRITORY_IDS);

  const claims: CustomClaimsPayload = {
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
