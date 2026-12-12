import policyJson from '../policy.json';

export const CANONICAL_ROLES = [
  'super_admin',
  'sales_rep',
  'delivery_lead',
  'finance',
  'client',
] as const;

export type CanonicalRole = (typeof CANONICAL_ROLES)[number];

export interface FirebaseCustomClaims {
  role: CanonicalRole;
  shopId?: string;
}

export interface ProposalApprovalPolicy {
  highRiskThresholdAmount: number;
  highRiskActionTypes: string[];
  standardApprovers: CanonicalRole[];
  highRiskApprovers: CanonicalRole[];
  blockedActors: string[];
}

export interface SandboxPolicy {
  sensitiveKeywords: string[];
  approvalMandatedAgents: string[];
  agentAllowedRoles: Record<string, CanonicalRole[]>;
}

export interface RbacPolicy {
  version: string;
  roles: CanonicalRole[];
  roleHierarchy: Record<CanonicalRole, number>;
  blockedSystemActors: string[];
  permissions: Record<CanonicalRole, string[]>;
  routePermissions: Record<string, CanonicalRole[]>;
  proposalApprovalPolicy: ProposalApprovalPolicy;
  sandboxPolicy: SandboxPolicy;
  legacyRoleMap: Record<string, CanonicalRole>;
}

export const RBAC_POLICY: RbacPolicy = policyJson as RbacPolicy;

const CANONICAL_ROLE_SET = new Set<string>(CANONICAL_ROLES);
const BLOCKED_ACTOR_SET = new Set<string>(
  RBAC_POLICY.blockedSystemActors.map((r) => r.toLowerCase())
);

export function isCanonicalRole(role: unknown): role is CanonicalRole {
  return typeof role === 'string' && CANONICAL_ROLE_SET.has(role);
}

export function isBlockedSystemActor(role: unknown): boolean {
  return typeof role === 'string' && BLOCKED_ACTOR_SET.has(role.trim().toLowerCase());
}

/**
 * Explicit migration adapter: normalizes canonical or legacy role names
 * to one of the five canonical tiers. Returns null for unknown/missing roles
 * (deny-by-default).
 */
export function normalizeLegacyRole(role: unknown): CanonicalRole | null {
  if (typeof role !== 'string') return null;
  const trimmed = role.trim().toLowerCase();
  if (!trimmed) return null;
  if (isCanonicalRole(trimmed)) return trimmed;
  return RBAC_POLICY.legacyRoleMap[trimmed] ?? null;
}

export function hasPermission(role: unknown, permission: string): boolean {
  if (!isCanonicalRole(role)) return false;
  const perms = RBAC_POLICY.permissions[role] ?? [];
  return perms.includes('*') || perms.includes(permission);
}

export function canAccessRoute(role: unknown, routeKey: string): boolean {
  if (!isCanonicalRole(role)) return false;
  const allowed = RBAC_POLICY.routePermissions[routeKey];
  if (!allowed) return false;
  return allowed.includes(role);
}

export function isRoleDowngrade(
  previousRole: unknown,
  nextRole: CanonicalRole
): boolean {
  const normalizedPrev = normalizeLegacyRole(previousRole);
  if (!normalizedPrev) return false;
  return RBAC_POLICY.roleHierarchy[nextRole] < RBAC_POLICY.roleHierarchy[normalizedPrev];
}

export function getAllowedProposalApprovers(
  actionType: string,
  amount = 0
): CanonicalRole[] {
  const policy = RBAC_POLICY.proposalApprovalPolicy;
  const isHighRisk =
    policy.highRiskActionTypes.includes(actionType) ||
    amount >= policy.highRiskThresholdAmount;
  return isHighRisk ? [...policy.highRiskApprovers] : [...policy.standardApprovers];
}

export function canApproveProposal(
  role: unknown,
  actionType: string,
  amount = 0
): boolean {
  if (isBlockedSystemActor(role) || !isCanonicalRole(role)) return false;
  return getAllowedProposalApprovers(actionType, amount).includes(role);
}
