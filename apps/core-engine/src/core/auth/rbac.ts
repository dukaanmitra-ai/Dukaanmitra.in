import { Request, Response, NextFunction } from 'express';

/**
 * 5-tier RBAC roles across DukaanMitra OS:
 * - super_admin: full system & founder approval authority
 * - sales_rep: merchant onboarding & sales pipeline
 * - delivery_lead: live delivery & logistics operations
 * - finance: billing, payouts, and COD settlement
 * - client: consumer-facing order tracking
 */
export type UserRole =
  | 'super_admin'
  | 'sales_rep'
  | 'delivery_lead'
  | 'finance'
  | 'client';

export const VALID_ROLES: readonly UserRole[] = [
  'super_admin',
  'sales_rep',
  'delivery_lead',
  'finance',
  'client',
] as const;

export interface AuthenticatedRequest extends Request {
  actorRole?: UserRole;
  actorId?: string;
}

export function isValidRole(value: unknown): value is UserRole {
  return typeof value === 'string' && (VALID_ROLES as readonly string[]).includes(value);
}

/**
 * Express middleware enforcing 5-tier RBAC on protected endpoints.
 * Reads role from `x-user-role` or `x-role` header.
 */
export function requireRoles(...allowedRoles: UserRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    const rawRole = (req.headers['x-user-role'] ?? req.headers['x-role']) as string | undefined;

    if (!rawRole) {
      res.status(403).json({
        success: false,
        error: 'Forbidden: missing x-user-role header',
      });
      return;
    }

    const normalizedRole = rawRole.trim().toLowerCase();
    if (!isValidRole(normalizedRole) || !allowedRoles.includes(normalizedRole)) {
      res.status(403).json({
        success: false,
        error: `Forbidden: role '${rawRole}' is not permitted for this operation`,
      });
      return;
    }

    req.actorRole = normalizedRole;
    req.actorId = ((req.headers['x-user-id'] as string | undefined) || normalizedRole).trim();
    next();
  };
}

/**
 * Allowlists per role for outbound n8n webhook payloads.
 * Enforces strict 5-tier RBAC data minimization so downstream workflows
 * only receive fields authorized for their role tier.
 */
const ROLE_PAYLOAD_ALLOWLIST: Record<Exclude<UserRole, 'super_admin'>, readonly string[]> = {
  sales_rep: [
    'eventId',
    'eventType',
    'storeId',
    'storeName',
    'phone',
    'templateKey',
    'productsSeeded',
    'orderId',
    'orderState',
    'providerId',
    'updatedAt',
  ],
  delivery_lead: [
    'eventId',
    'eventType',
    'orderId',
    'storeId',
    'storeName',
    'providerId',
    'orderState',
    'previousState',
    'fulfillmentId',
    'fulfillmentType',
    'fulfillmentCode',
    'fulfillmentDesc',
    'tracking',
    'agentName',
    'agentPhone',
    'gps',
    'buyerName',
    'buyerPhone',
    'phone',
    'templateKey',
    'updatedByRole',
    'updatedAt',
  ],
  finance: [
    'eventId',
    'eventType',
    'orderId',
    'storeId',
    'storeName',
    'templateKey',
    'amount',
    'currency',
    'paymentType',
    'paymentStatus',
    'codSettlement',
    'orderState',
    'productsSeeded',
    'riskReason',
    'updatedAt',
  ],
  client: [
    'eventId',
    'eventType',
    'orderId',
    'orderState',
    'fulfillmentCode',
    'fulfillmentDesc',
    'tracking',
    'agentName',
    'storeName',
    'updatedAt',
  ],
};

/**
 * Filters a payload object to include only fields permitted for `targetRole`.
 */
export function filterPayloadByRole(
  targetRole: UserRole,
  payload: Record<string, any>
): Record<string, any> {
  if (targetRole === 'super_admin') {
    return { ...payload };
  }

  const allowedKeys = new Set(ROLE_PAYLOAD_ALLOWLIST[targetRole]);
  const filtered: Record<string, any> = {};

  for (const [key, value] of Object.entries(payload)) {
    if (allowedKeys.has(key) && value !== undefined) {
      filtered[key] = value;
    }
  }

  return filtered;
}
