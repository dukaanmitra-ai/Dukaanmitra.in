export declare const CANONICAL_ROLES: readonly ["super_admin", "sales_rep", "delivery_lead", "finance", "client"];
export type CanonicalRole = (typeof CANONICAL_ROLES)[number];
export declare const ACCOUNT_STATUSES: readonly ["active", "pending", "suspended"];
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];
export declare const INTERNAL_ROLES: readonly CanonicalRole[];
export declare const MAX_CUSTOM_CLAIMS_BYTES = 1000;
export interface FirebaseCustomClaims {
    role: CanonicalRole;
    status: AccountStatus;
    shopId?: string;
}
export type Permission = 'users:read' | 'users:manage_roles' | 'users:manage_status' | 'shops:read_all' | 'shops:read_own' | 'shops:create' | 'shops:update_all' | 'shops:update_own' | 'shops:delete' | 'inventory:read' | 'inventory:write' | 'sales:read' | 'sales:write' | 'ledger:read' | 'ledger:write' | 'orders:read' | 'orders:manage_fulfillment' | 'finance:reconcile' | 'audit_logs:read' | 'metrics:read' | 'seo_dashboard:access' | 'admin_console:access' | 'engineering_bible:access' | 'knowledge:read' | 'knowledge:write' | 'agent:command' | 'agent:confirm';
export declare const ROLE_PERMISSIONS: Readonly<Record<CanonicalRole, readonly Permission[]>>;
/**
 * Deterministic migration map from legacy role strings to canonical five-tier roles.
 * Unknown values are NOT mapped and fail closed.
 */
export declare const LEGACY_ROLE_MAP: Readonly<Record<string, CanonicalRole>>;
export type PrismaUserRole = 'SUPER_ADMIN' | 'SALES_REP' | 'DELIVERY_LEAD' | 'FINANCE' | 'CLIENT';
export declare function isCanonicalRole(value: unknown): value is CanonicalRole;
export declare function isAccountStatus(value: unknown): value is AccountStatus;
export declare function normalizeRole(value: unknown, options?: {
    allowLegacy?: boolean;
}): CanonicalRole | null;
export declare function isInternalRole(role: CanonicalRole | null | undefined): boolean;
export declare function hasPermission(role: CanonicalRole | null | undefined, permission: Permission): boolean;
export declare function hasAnyRole(role: CanonicalRole | null | undefined, allowedRoles: readonly CanonicalRole[]): boolean;
export declare function toPrismaUserRole(role: CanonicalRole): PrismaUserRole;
export declare function fromPrismaUserRole(role: PrismaUserRole): CanonicalRole;
/**
 * Builds a compact Firebase custom claims object containing only role, status, and optional shopId,
 * enforcing Firebase's 1,000-byte custom claim payload guardrail.
 */
export declare function buildCustomClaims(input: {
    role: CanonicalRole;
    status: AccountStatus;
    shopId?: string | null;
}): FirebaseCustomClaims;
