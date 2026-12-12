import fs from 'fs';
import path from 'path';

export type CanonicalRole =
  | 'super_admin'
  | 'sales_rep'
  | 'delivery_lead'
  | 'finance'
  | 'client';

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

function loadPolicyManifest(): RbacPolicyManifest {
  const candidates = [
    path.resolve(__dirname, '../../../../../packages/rbac-policy/policy.json'),
    path.resolve(process.cwd(), 'packages/rbac-policy/policy.json'),
    path.resolve(process.cwd(), '../../packages/rbac-policy/policy.json'),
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

export function isCanonicalRole(role: unknown): role is CanonicalRole {
  return typeof role === 'string' && CANONICAL_ROLE_SET.has(role);
}

export function hasCoreEnginePermission(action: string, role: unknown): boolean {
  if (!isCanonicalRole(role)) {
    return false;
  }
  const allowedRoles = RBAC_POLICY.surfaces['core-engine']?.[action];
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
