import type { NextRequest } from 'next/server';
import { adminAuth, adminDb } from '@/lib/firebase-admin';
import { AuditService } from '@/lib/modules/audit/services/audit-service';

export type ApproverRole = 'owner' | 'manager';
export type MerchantRole = 'owner' | 'manager' | 'staff' | 'super_admin';

export const APPROVER_ROLES: readonly string[] = ['owner', 'manager'];
export const MERCHANT_ROLES: readonly string[] = ['owner', 'manager', 'staff', 'super_admin'];

export interface VerifiedActor {
  id: string;
  role: string;
  shopId?: string;
  email?: string;
  verified: true;
}

export class AuthGuardError extends Error {
  public readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'AuthGuardError';
    this.status = status;
  }
}

export interface RequireVerifiedActorOptions {
  allowedRoles?: readonly string[];
  requestedShopId?: string;
  route?: string;
  deps?: ServerAuthDeps;
}

export interface ServerAuthDeps {
  verifyIdToken: (token: string, checkRevoked?: boolean) => Promise<{
    uid: string;
    email?: string;
    auth_time?: number;
    iat?: number;
  }>;
  getUserDoc: (uid: string) => Promise<{ exists: boolean; data: () => Record<string, unknown> | undefined }>;
  auditLog?: typeof AuditService.log;
}

const defaultDeps: ServerAuthDeps = {
  verifyIdToken: (token, checkRevoked = true) => adminAuth.verifyIdToken(token, checkRevoked),
  getUserDoc: (uid) => adminDb.collection('users').doc(uid).get(),
  auditLog: AuditService.log.bind(AuditService),
};

function toEpochMillis(value: unknown): number | null {
  if (!value) return null;
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (value instanceof Date) {
    return value.getTime();
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : parsed;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (typeof record.toMillis === 'function') {
      return (record.toMillis as () => number)();
    }
    if (typeof record.seconds === 'number') {
      const nanos = typeof record.nanoseconds === 'number' ? record.nanoseconds : 0;
      return record.seconds * 1000 + Math.floor(nanos / 1_000_000);
    }
  }
  return null;
}

async function safeAuditLog(
  auditFn: typeof AuditService.log | undefined,
  details: Parameters<typeof AuditService.log>[0]
) {
  if (!auditFn) return;
  try {
    await auditFn(details);
  } catch {
    // Audit logging must never mask security denials
  }
}

function getRequestMetadata(request: Request | NextRequest): { ipAddress?: string; userAgent?: string } {
  return {
    ipAddress: request.headers.get('x-forwarded-for') || undefined,
    userAgent: request.headers.get('user-agent') || undefined,
  };
}

export async function requireVerifiedActor(
  request: Request | NextRequest,
  options: RequireVerifiedActorOptions = {}
): Promise<VerifiedActor> {
  const deps = options.deps ?? defaultDeps;
  const route = options.route ?? 'api';
  const metadata = getRequestMetadata(request);

  const authHeader = request.headers.get('authorization') || request.headers.get('Authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    await safeAuditLog(deps.auditLog, {
      actorId: 'anonymous',
      actorRole: 'anonymous',
      action: 'auth:token:missing',
      targetType: 'route',
      targetId: route,
      metadata,
    });
    throw new AuthGuardError(401, 'Authentication required. Missing Bearer token.');
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    await safeAuditLog(deps.auditLog, {
      actorId: 'anonymous',
      actorRole: 'anonymous',
      action: 'auth:token:empty',
      targetType: 'route',
      targetId: route,
      metadata,
    });
    throw new AuthGuardError(401, 'Authentication required. Empty Bearer token.');
  }

  let decoded: { uid: string; email?: string; auth_time?: number; iat?: number };
  try {
    decoded = await deps.verifyIdToken(token, true);
  } catch {
    await safeAuditLog(deps.auditLog, {
      actorId: 'anonymous',
      actorRole: 'anonymous',
      action: 'auth:token:invalid',
      targetType: 'route',
      targetId: route,
      metadata,
    });
    throw new AuthGuardError(401, 'Invalid, expired, or revoked authentication token.');
  }

  if (!decoded?.uid) {
    throw new AuthGuardError(401, 'Invalid authentication token payload.');
  }

  const userDoc = await deps.getUserDoc(decoded.uid);
  if (!userDoc.exists) {
    await safeAuditLog(deps.auditLog, {
      actorId: decoded.uid,
      actorRole: 'unknown',
      action: 'auth:user:missing',
      targetType: 'user',
      targetId: decoded.uid,
      metadata,
    });
    throw new AuthGuardError(401, 'Authenticated user profile not found.');
  }

  const userData = userDoc.data() ?? {};
  const status = typeof userData.status === 'string' ? userData.status : undefined;
  const role = typeof userData.role === 'string' ? userData.role : undefined;
  const shopId = typeof userData.shopId === 'string' && userData.shopId.trim() ? userData.shopId.trim() : undefined;

  if (status !== 'active') {
    await safeAuditLog(deps.auditLog, {
      actorId: decoded.uid,
      actorRole: role ?? 'unknown',
      action: 'auth:user:inactive',
      targetType: 'user',
      targetId: decoded.uid,
      shopId,
      after: { status },
      metadata,
    });
    throw new AuthGuardError(403, 'User account is not active.');
  }

  const revokedAtMs = toEpochMillis(userData.sessionRevokedAt);
  const tokenIssuedAtSeconds = decoded.auth_time ?? decoded.iat ?? 0;
  const tokenIssuedAtMs = tokenIssuedAtSeconds * 1000;
  if (revokedAtMs !== null && tokenIssuedAtMs < revokedAtMs) {
    await safeAuditLog(deps.auditLog, {
      actorId: decoded.uid,
      actorRole: role ?? 'unknown',
      action: 'auth:session:revoked',
      targetType: 'user',
      targetId: decoded.uid,
      shopId,
      metadata,
    });
    throw new AuthGuardError(401, 'Session has been revoked. Please sign in again.');
  }

  if (!role) {
    await safeAuditLog(deps.auditLog, {
      actorId: decoded.uid,
      actorRole: 'unknown',
      action: 'auth:role:missing',
      targetType: 'user',
      targetId: decoded.uid,
      shopId,
      metadata,
    });
    throw new AuthGuardError(403, 'User role is not configured.');
  }

  const actor: VerifiedActor = {
    id: decoded.uid,
    role,
    shopId,
    email: decoded.email ?? (typeof userData.email === 'string' ? userData.email : undefined),
    verified: true,
  };

  if (options.allowedRoles) {
    await enforceRole(actor, options.allowedRoles, { route, auditLog: deps.auditLog, metadata });
  }

  if (options.requestedShopId) {
    await enforceTenantAccess(actor, options.requestedShopId, { route, auditLog: deps.auditLog, metadata });
  }

  return actor;
}

export async function enforceRole(
  actor: VerifiedActor,
  allowedRoles: readonly string[],
  context: { route?: string; auditLog?: typeof AuditService.log; metadata?: { ipAddress?: string; userAgent?: string } } = {}
): Promise<void> {
  if (!actor.verified || !allowedRoles.includes(actor.role)) {
    await safeAuditLog(context.auditLog ?? defaultDeps.auditLog, {
      actorId: actor.id,
      actorRole: actor.role,
      action: 'auth:role:denied',
      targetType: 'route',
      targetId: context.route ?? 'api',
      shopId: actor.shopId,
      after: { allowedRoles },
      metadata: context.metadata,
    });
    throw new AuthGuardError(403, `Role '${actor.role}' is not authorized for this action.`);
  }
}

export async function enforceTenantAccess(
  actor: VerifiedActor,
  requestedShopId: string,
  context: { route?: string; auditLog?: typeof AuditService.log; metadata?: { ipAddress?: string; userAgent?: string } } = {}
): Promise<string> {
  if (!requestedShopId || !requestedShopId.trim()) {
    throw new AuthGuardError(400, 'Shop ID is required.');
  }

  const normalizedShopId = requestedShopId.trim();
  if (actor.role !== 'super_admin' && (!actor.shopId || actor.shopId !== normalizedShopId)) {
    await safeAuditLog(context.auditLog ?? defaultDeps.auditLog, {
      actorId: actor.id,
      actorRole: actor.role,
      action: 'auth:tenant:denied',
      targetType: 'shop',
      targetId: normalizedShopId,
      shopId: actor.shopId,
      after: { requestedShopId: normalizedShopId },
      metadata: context.metadata,
    });
    throw new AuthGuardError(403, 'Cross-tenant access denied.');
  }

  return normalizedShopId;
}
