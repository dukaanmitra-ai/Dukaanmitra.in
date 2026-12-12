import permissionsData from '../permissions.json';

export const ROLES = [
  'super_admin',
  'sales_rep',
  'delivery_lead',
  'finance',
  'client',
] as const;

export type RbacRole = (typeof ROLES)[number];

export const USER_STATUSES = [
  'active',
  'pending',
  'suspended',
  'revoked',
] as const;

export type UserStatus = (typeof USER_STATUSES)[number];

export type RbacPermission =
  | 'admin:dashboard'
  | 'users:manage'
  | 'claims:sync'
  | 'audit:read'
  | 'metrics:read'
  | 'shop:read'
  | 'shop:write'
  | 'shop:delete'
  | 'khata:read'
  | 'khata:write'
  | 'ledger:read'
  | 'ledger:create'
  | 'ledger:approve'
  | 'finance:read'
  | 'finance:write'
  | 'orders:read'
  | 'orders:write'
  | 'delivery:read'
  | 'delivery:write'
  | 'inventory:read'
  | 'inventory:write'
  | 'customers:read'
  | 'customers:write'
  | 'knowledge:read'
  | 'knowledge:write'
  | 'memory:read'
  | 'memory:write'
  | 'ai:command'
  | 'ai:approve';

export interface RolePolicy {
  crossTenant: boolean;
  permissions: readonly RbacPermission[];
}

export interface FirebaseCustomClaims {
  uid?: string;
  email?: string;
  email_verified?: boolean;
  role: RbacRole;
  shop_id?: string | null;
  status: UserStatus;
  auth_time?: number;
}

export interface AuthorizationCheckOptions {
  permission?: RbacPermission;
  allowedRoles?: readonly RbacRole[];
  shopId?: string | null;
}

export interface AuthorizationResult {
  allowed: boolean;
  statusCode: 200 | 401 | 403;
  code:
    | 'OK'
    | 'UNAUTHENTICATED'
    | 'INVALID_ROLE'
    | 'ACCOUNT_INACTIVE'
    | 'PERMISSION_DENIED'
    | 'ROLE_DENIED'
    | 'CROSS_TENANT_DENIED';
  reason?: string;
}

export const PERMISSION_MATRIX: Record<RbacRole, RolePolicy> =
  permissionsData.matrix as unknown as Record<RbacRole, RolePolicy>;

export const LEGACY_ROLE_MAP: Record<string, RbacRole> =
  permissionsData.legacyRoleMap as unknown as Record<string, RbacRole>;

export const PROTECTED_USER_FIELDS: readonly string[] =
  permissionsData.protectedUserFields;

export function isValidRole(role: unknown): role is RbacRole {
  return typeof role === 'string' && (ROLES as readonly string[]).includes(role);
}

export function isActiveStatus(status: unknown): boolean {
  return status === 'active';
}

export function normalizeRole(role: unknown): RbacRole | null {
  if (typeof role !== 'string') return null;
  const key = role.trim().toLowerCase();
  if (isValidRole(key)) return key;
  return LEGACY_ROLE_MAP[key] ?? null;
}

export function hasPermission(
  role: unknown,
  permission: RbacPermission
): boolean {
  if (!isValidRole(role)) return false;
  return PERMISSION_MATRIX[role].permissions.includes(permission);
}

export function hasAnyRole(
  role: unknown,
  allowedRoles: readonly RbacRole[]
): boolean {
  if (!isValidRole(role)) return false;
  return allowedRoles.includes(role);
}

export function canAccessTenant(
  claims: Pick<FirebaseCustomClaims, 'role' | 'shop_id' | 'status'> | null | undefined,
  targetShopId: string | null | undefined
): boolean {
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

export function extractClaims(
  tokenPayload: Record<string, unknown> | null | undefined
): FirebaseCustomClaims | null {
  if (!tokenPayload || typeof tokenPayload !== 'object') return null;
  const rawRole = tokenPayload.role;
  const role = isValidRole(rawRole) ? rawRole : null;
  if (!role) return null;

  const rawStatus = tokenPayload.status;
  const status: UserStatus =
    typeof rawStatus === 'string' &&
    (USER_STATUSES as readonly string[]).includes(rawStatus)
      ? (rawStatus as UserStatus)
      : 'suspended';

  const rawShopId = tokenPayload.shop_id ?? tokenPayload.shopId ?? null;
  const shop_id =
    typeof rawShopId === 'string' && rawShopId.trim().length > 0
      ? rawShopId.trim()
      : null;

  return {
    uid: typeof tokenPayload.uid === 'string' ? tokenPayload.uid : typeof tokenPayload.sub === 'string' ? tokenPayload.sub : undefined,
    email: typeof tokenPayload.email === 'string' ? tokenPayload.email : undefined,
    email_verified: tokenPayload.email_verified === true,
    role,
    shop_id,
    status,
    auth_time: typeof tokenPayload.auth_time === 'number' ? tokenPayload.auth_time : undefined,
  };
}

export function evaluateAuthorization(
  claims: FirebaseCustomClaims | null | undefined,
  options: AuthorizationCheckOptions = {}
): AuthorizationResult {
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
