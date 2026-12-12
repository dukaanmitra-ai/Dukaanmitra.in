import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { CanonicalRole, normalizeRole } from '../../core/contracts/canonical.contract';

export interface AuthActor {
  actorId: string;
  role: CanonicalRole;
  storeId?: string;
  authMethod: 'api-key' | 'bearer-token';
}

export interface AuthenticatedRequest extends Request {
  actor?: AuthActor;
}

function getConfiguredApiKeys(): string[] {
  const keys = [
    process.env.CORE_ENGINE_API_KEY,
    process.env.DUKAANMITRA_API_KEY,
    process.env.INTERNAL_SERVICE_TOKEN,
  ].filter((k): k is string => Boolean(k && k.trim().length > 0));

  if (keys.length === 0 && process.env.NODE_ENV !== 'production') {
    keys.push('dev-core-engine-key');
  }
  return keys;
}

function getTokenSecret(): string {
  return process.env.CORE_ENGINE_JWT_SECRET || process.env.APP_SECRET || 'dev-core-engine-secret';
}

/**
 * Signs a lightweight HMAC bearer token for authenticated clients and tests.
 * Format: base64url(payload).base64url(hmac-sha256)
 */
export function signActorToken(payload: { actorId: string; role: CanonicalRole; storeId?: string; exp?: number }): string {
  const body = {
    ...payload,
    exp: payload.exp ?? Math.floor(Date.now() / 1000) + 60 * 60 * 24,
  };
  const encoded = Buffer.from(JSON.stringify(body), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getTokenSecret()).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyActorToken(token: string): AuthActor | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, signature] = parts;
  const expectedSig = crypto.createHmac('sha256', getTokenSecret()).update(encoded).digest('base64url');

  const sigBuf = Buffer.from(signature);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const decoded = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (decoded.exp && Date.now() / 1000 > decoded.exp) {
      return null;
    }
    const role = normalizeRole(decoded.role);
    if (!decoded.actorId || !role) return null;
    return {
      actorId: String(decoded.actorId),
      role,
      storeId: decoded.storeId ? String(decoded.storeId) : undefined,
      authMethod: 'bearer-token',
    };
  } catch {
    return null;
  }
}

function timingSafeIncludes(candidates: string[], provided: string): boolean {
  const providedBuf = Buffer.from(provided);
  return candidates.some((candidate) => {
    const candBuf = Buffer.from(candidate);
    return candBuf.length === providedBuf.length && crypto.timingSafeEqual(candBuf, providedBuf);
  });
}

/**
 * Authenticates requests via either:
 * 1. `Authorization: Bearer <signed-actor-token>`
 * 2. `X-API-Key: <configured-key>` (or `Authorization: Bearer <configured-key>`) with `X-Actor-Id` & `X-Actor-Role` headers.
 */
export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const authHeader = req.header('authorization');
  const apiKeyHeader = req.header('x-api-key');

  let bearerToken: string | undefined;
  if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
    bearerToken = authHeader.slice(7).trim();
  }

  // 1. Try signed actor bearer token first
  if (bearerToken && bearerToken.includes('.')) {
    const verified = verifyActorToken(bearerToken);
    if (verified) {
      req.actor = verified;
      next();
      return;
    }
  }

  // 2. Try service / client API key
  const presentedKey = apiKeyHeader?.trim() || bearerToken;
  const configuredKeys = getConfiguredApiKeys();
  if (presentedKey && configuredKeys.length > 0 && timingSafeIncludes(configuredKeys, presentedKey)) {
    const rawRole = req.header('x-actor-role');
    const normalizedRole = normalizeRole(rawRole);
    if (!normalizedRole) {
      res.status(403).json({
        success: false,
        error: 'Missing or invalid X-Actor-Role header (expected SUPER_ADMIN, STORE_OWNER, STORE_MANAGER, STAFF, or VIEWER)',
      });
      return;
    }
    const actorId = req.header('x-actor-id')?.trim() || 'service-actor';
    const storeId = req.header('x-store-id')?.trim() || undefined;
    req.actor = {
      actorId,
      role: normalizedRole,
      storeId,
      authMethod: 'api-key',
    };
    next();
    return;
  }

  res.status(401).json({
    success: false,
    error: 'Authentication required. Provide a valid Authorization Bearer token or X-API-Key header.',
  });
}

/**
 * Enforces five-tier RBAC permission checks on canonical API routes.
 */
export function requireRoles(...allowedRoles: CanonicalRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.actor) {
      res.status(401).json({ success: false, error: 'Authentication required' });
      return;
    }

    if (!allowedRoles.includes(req.actor.role)) {
      res.status(403).json({
        success: false,
        error: `Role '${req.actor.role}' is not authorized for this operation. Allowed roles: ${allowedRoles.join(', ')}`,
      });
      return;
    }

    // Store-scoped actors (except SUPER_ADMIN) cannot access a different store when bound to a storeId
    const paramStoreId = req.params.storeId;
    if (
      req.actor.role !== 'SUPER_ADMIN' &&
      req.actor.storeId &&
      paramStoreId &&
      req.actor.storeId !== paramStoreId
    ) {
      res.status(403).json({
        success: false,
        error: `Actor is scoped to store '${req.actor.storeId}' and cannot access store '${paramStoreId}'`,
      });
      return;
    }

    next();
  };
}
