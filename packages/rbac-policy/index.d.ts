export type CanonicalRole =
  | 'super_admin'
  | 'sales_rep'
  | 'delivery_lead'
  | 'finance'
  | 'client';

export type RbacSurface =
  | 'core-engine'
  | 'dukaan-in-next'
  | 'ai-services'
  | 'mitra-os-web';

export interface CustomClaimsPayload {
  role: CanonicalRole;
  tenantIds?: string[];
  territoryIds?: string[];
  tenantLookupRequired?: boolean;
  sessionRevokedAt: number;
}

export interface CustomClaimsInput {
  role: CanonicalRole;
  tenantIds?: string[];
  territoryIds?: string[];
  sessionRevokedAt?: number | string | Date;
}

export declare const RBAC_POLICY: {
  version: string;
  roles: CanonicalRole[];
  customClaims: {
    maxPayloadBytes: number;
    maxInlineTenantIds: number;
    maxInlineTerritoryIds: number;
    fields: string[];
  };
  surfaces: Record<RbacSurface, Record<string, CanonicalRole[]>>;
};

export declare const CANONICAL_ROLES: readonly CanonicalRole[];
export declare const MAX_CUSTOM_CLAIMS_BYTES: number;
export declare const MAX_INLINE_TENANT_IDS: number;

export declare function isCanonicalRole(role: unknown): role is CanonicalRole;
export declare function hasPermission(
  surface: RbacSurface,
  action: string,
  role: unknown
): boolean;
export declare function toEpochSeconds(value: unknown): number | null;
export declare function isSessionRevoked(
  tokenTimestampSeconds: unknown,
  sessionRevokedAt: unknown
): boolean;
export declare function buildCustomClaimsPayload(
  input: CustomClaimsInput
): CustomClaimsPayload;
