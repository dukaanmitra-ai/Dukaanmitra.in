import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { EventType } from '../events/types';

export const ROLES = [
  'super_admin',
  'sales_rep',
  'delivery_lead',
  'finance',
  'client',
] as const;

export type UserRole = (typeof ROLES)[number];

export interface ActorContext {
  actorId: string;
  role: UserRole;
  storeId?: string;
  source?: string;
}

export interface AuthenticatedRequest extends Request {
  actor?: ActorContext;
}

const VALID_ROLE_SET = new Set<string>(ROLES);

/**
 * Verifies an optional HMAC-signed bearer token formatted as:
 *   dm_<base64url(jsonPayload)>.<hmacSha256Hex>
 * Falls back to trusted internal headers (X-Actor-Id + X-Actor-Role) for service-to-service
 * or authenticated thin-client requests.
 */
export function parseActorFromRequest(req: Request): ActorContext | null {
  const secret = process.env.CORE_AUTH_SECRET || process.env.APP_SECRET || 'dev-only-change-me';
  const authHeader = req.header('authorization') || req.header('Authorization');

  if (authHeader && authHeader.startsWith('Bearer dm_')) {
    const raw = authHeader.slice('Bearer dm_'.length).trim();
    const parts = raw.split('.');
    if (parts.length === 2) {
      const [payloadB64, sig] = parts;
      const expected = crypto.createHmac('sha256', secret).update(payloadB64).digest('hex');
      if (sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
        try {
          const decoded = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
          if (decoded.actorId && VALID_ROLE_SET.has(decoded.role)) {
            return {
              actorId: String(decoded.actorId),
              role: decoded.role as UserRole,
              storeId: decoded.storeId ? String(decoded.storeId) : undefined,
              source: decoded.source ? String(decoded.source) : undefined,
            };
          }
        } catch {
          return null;
        }
      }
    }
    return null;
  }

  const actorId = req.header('x-actor-id') || (req.query.actorId as string | undefined);
  const role = req.header('x-actor-role') || (req.query.role as string | undefined);
  const storeId = req.header('x-store-id') || (req.query.storeId as string | undefined);
  const source = req.header('x-client-source') || (req.query.source as string | undefined);

  if (!actorId || !role) {
    return null;
  }

  if (!VALID_ROLE_SET.has(role)) {
    return null;
  }

  return {
    actorId: String(actorId),
    role: role as UserRole,
    storeId: storeId ? String(storeId) : undefined,
    source: source ? String(source) : undefined,
  };
}

export function createSignedActorToken(actor: ActorContext): string {
  const secret = process.env.CORE_AUTH_SECRET || process.env.APP_SECRET || 'dev-only-change-me';
  const payloadB64 = Buffer.from(JSON.stringify(actor), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(payloadB64).digest('hex');
  return `dm_${payloadB64}.${sig}`;
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const actor = parseActorFromRequest(req);
  if (!actor) {
    res.status(401).json({
      success: false,
      error: 'Authentication required. Provide valid Bearer token or X-Actor-Id and X-Actor-Role headers.',
    });
    return;
  }
  req.actor = actor;
  next();
}

/**
 * 5-tier RBAC permission matrix for event ingestion.
 */
const EVENT_INGEST_PERMISSIONS: Record<string, ReadonlySet<UserRole>> = {
  [EventType.HINGLISH_KHATA_PARSED]: new Set<UserRole>(['super_admin', 'finance']),
  [EventType.MERCHANT_ONBOARDING_HANDOFF]: new Set<UserRole>(['super_admin', 'sales_rep']),
  [EventType.DELIVERY_STATUS_UPDATED]: new Set<UserRole>(['super_admin', 'delivery_lead']),
  [EventType.MRR_REPORT_REQUESTED]: new Set<UserRole>(['super_admin', 'finance']),
  [EventType.SALE_ADD]: new Set<UserRole>(['super_admin', 'finance', 'sales_rep', 'client']),
  [EventType.ONBOARD_START]: new Set<UserRole>(['super_admin', 'sales_rep', 'client']),
  [EventType.INVENTORY_INTENT]: new Set<UserRole>(['super_admin', 'sales_rep', 'delivery_lead', 'client']),
  [EventType.KNOWLEDGE_CAPTURED]: new Set<UserRole>(['super_admin', 'sales_rep', 'finance', 'client']),
};

export function canIngestEvent(role: UserRole, eventType: string): boolean {
  if (role === 'super_admin') return true;
  const allowed = EVENT_INGEST_PERMISSIONS[eventType];
  return allowed ? allowed.has(role) : false;
}

/**
 * 5-tier RBAC permission matrix for proposal creation.
 */
const PROPOSAL_CREATE_PERMISSIONS: Record<string, ReadonlySet<UserRole>> = {
  hinglish_khata_parsed: new Set<UserRole>(['super_admin', 'finance']),
  ledger_posting: new Set<UserRole>(['super_admin', 'finance', 'client']),
  merchant_onboarding_handoff: new Set<UserRole>(['super_admin', 'sales_rep']),
  delivery_status_updated: new Set<UserRole>(['super_admin', 'delivery_lead']),
  mrr_reporting: new Set<UserRole>(['super_admin', 'finance']),
};

export function canCreateProposal(role: UserRole, actionType: string): boolean {
  if (role === 'super_admin') return true;
  const allowed = PROPOSAL_CREATE_PERMISSIONS[actionType];
  return allowed ? allowed.has(role) : false;
}

/**
 * 5-tier RBAC check for approving/rejecting a proposal.
 * High-risk financial / super_admin proposals strictly require `super_admin`.
 */
export function canResolveProposal(role: UserRole, requiredRole: string): boolean {
  if (role === 'super_admin') return true;
  if (requiredRole === 'super_admin') return false;
  return role === requiredRole;
}

export function canViewProposal(actor: ActorContext, proposal: { storeId: string; actorId: string; requiredRole: string; actionType: string }): boolean {
  if (actor.role === 'super_admin') return true;
  if (actor.role === 'finance') {
    return proposal.actionType === 'hinglish_khata_parsed' || proposal.actionType === 'ledger_posting' || proposal.actionType === 'mrr_reporting';
  }
  if (actor.role === 'sales_rep') {
    return proposal.actionType === 'merchant_onboarding_handoff' || proposal.actorId === actor.actorId;
  }
  if (actor.role === 'delivery_lead') {
    return proposal.actionType === 'delivery_status_updated' || proposal.actorId === actor.actorId;
  }
  // client can only view proposals for their own store
  return Boolean(actor.storeId && actor.storeId === proposal.storeId);
}
