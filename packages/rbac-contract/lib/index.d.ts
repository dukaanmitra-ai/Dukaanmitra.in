export declare const ROLES: readonly [
  'super_admin',
  'sales_rep',
  'delivery_lead',
  'finance',
  'client'
];
export type RbacRole = (typeof ROLES)[number];

export declare const USER_STATUSES: readonly [
  'active',
  'pending',
  'suspended',
  'revoked'
];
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

export declare const PERMISSION_MATRIX: Record<RbacRole, RolePolicy>;
export declare const LEGACY_ROLE_MAP: Record<string, RbacRole>;
export declare const PROTECTED_USER_FIELDS: readonly string[];

export declare function isValidRole(role: unknown): role is RbacRole;
export declare function isActiveStatus(status: unknown): boolean;
export declare function normalizeRole(role: unknown): RbacRole | null;
export declare function hasPermission(role: unknown, permission: RbacPermission): boolean;
export declare function hasAnyRole(role: unknown, allowedRoles: readonly RbacRole[]): boolean;
export declare function canAccessTenant(
  claims: Pick<FirebaseCustomClaims, 'role' | 'shop_id' | 'status'> | null | undefined,
  targetShopId: string | null | undefined
): boolean;
export declare function extractClaims(
  tokenPayload: Record<string, unknown> | null | undefined
): FirebaseCustomClaims | null;
export declare function evaluateAuthorization(
  claims: FirebaseCustomClaims | null | undefined,
  options?: AuthorizationCheckOptions
): AuthorizationResult;
