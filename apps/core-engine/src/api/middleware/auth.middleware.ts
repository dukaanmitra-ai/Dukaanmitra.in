import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { PrismaClient } from '@prisma/client';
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

export interface MerchantAuthContext {
  merchantId: string;
  phone?: string;
  storeId?: string;
  storeIds?: string[];
  role?: string;
  claims: Record<string, unknown>;
}

declare global {
  namespace Express {
    interface Request {
      rawBody?: Buffer;
      merchant?: MerchantAuthContext;
    }
  }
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

/**
 * Constant-time string comparison using SHA-256 digests so neither content nor
 * string length is leaked via timing side channels.
 */
export function timingSafeEqualString(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

/**
 * Constant-time HMAC-SHA256 hex digest verification against exact raw bytes.
 */
export function verifyHmacSha256Hex(rawBody: Buffer, secret: string, providedHex: string): boolean {
  if (!secret || !providedHex || !/^[0-9a-fA-F]{64}$/.test(providedHex)) {
    return false;
  }
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest();
  const provided = Buffer.from(providedHex, 'hex');
  if (expected.length !== provided.length) {
    return false;
  }
  return crypto.timingSafeEqual(expected, provided);
}

function getJwtSecret(override?: string): string {
  const secret = override ?? process.env.JWT_SECRET ?? process.env.CORE_ENGINE_JWT_SECRET ?? '';
  return secret.trim();
}

/**
 * Sign an HS256 JWT for merchant authentication (useful for tests & token issuance).
 */
export function signMerchantToken(
  payload: Record<string, unknown>,
  secret: string,
  expiresInSeconds: number = 3600
): string {
  if (!secret || !secret.trim()) {
    throw new Error('JWT signing secret must be non-empty');
  }
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(
    JSON.stringify({
      iat: now,
      exp: now + expiresInSeconds,
      ...payload,
    })
  ).toString('base64url');
  const signature = crypto
    .createHmac('sha256', secret)
    .update(`${header}.${body}`)
    .digest('base64url');
  return `${header}.${body}.${signature}`;
}

/**
 * Verify an HS256 JWT using constant-time signature comparison.
 * Returns null on any malformed, invalid, or expired token.
 */
export function verifyMerchantToken(token: string, secret: string): MerchantAuthContext | null {
  if (!secret || !token) {
    return null;
  }

  const parts = token.split('.');
  if (parts.length !== 3) {
    return null;
  }

  const [headerB64, payloadB64, signatureB64] = parts;
  if (!headerB64 || !payloadB64 || !signatureB64) {
    return null;
  }

  let header: Record<string, unknown>;
  let claims: Record<string, unknown>;
  try {
    header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8'));
    claims = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return null;
  }

  if (header.alg !== 'HS256') {
    return null;
  }

  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(`${headerB64}.${payloadB64}`)
    .digest();

  let providedSig: Buffer;
  try {
    providedSig = Buffer.from(signatureB64, 'base64url');
  } catch {
    return null;
  }

  if (expectedSig.length !== providedSig.length || !crypto.timingSafeEqual(expectedSig, providedSig)) {
    return null;
  }

  const now = Math.floor(Date.now() / 1000);
  if (claims.exp !== undefined) {
    if (typeof claims.exp !== 'number' || claims.exp <= now) {
      return null;
    }
  }
  if (claims.nbf !== undefined) {
    if (typeof claims.nbf !== 'number' || claims.nbf > now) {
      return null;
    }
  }

  const merchantId =
    (typeof claims.sub === 'string' && claims.sub) ||
    (typeof claims.merchantId === 'string' && claims.merchantId) ||
    (typeof claims.userId === 'string' && claims.userId) ||
    '';

  const storeId = typeof claims.storeId === 'string' && claims.storeId ? claims.storeId : undefined;
  const storeIds = Array.isArray(claims.storeIds)
    ? claims.storeIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
    : undefined;
  const phone = typeof claims.phone === 'string' && claims.phone ? claims.phone : undefined;
  const role = typeof claims.role === 'string' && claims.role ? claims.role : undefined;

  if (!merchantId && !storeId && (!storeIds || storeIds.length === 0)) {
    return null;
  }

  return {
    merchantId: merchantId || storeId || storeIds![0],
    phone,
    storeId,
    storeIds,
    role,
    claims,
  };
}

/**
 * Express middleware that requires a valid HS256 Bearer token.
 * Fails closed with HTTP 401 when JWT_SECRET is missing/empty or token is invalid.
 */
export function requireMerchantAuth(secretOverride?: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const secret = getJwtSecret(secretOverride);
    if (!secret) {
      res.status(401).json({ success: false, error: 'Authentication not configured' });
      return;
    }

    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ success: false, error: 'Missing or invalid Authorization header' });
      return;
    }

    const token = authHeader.slice('Bearer '.length).trim();
    const merchant = verifyMerchantToken(token, secret);
    if (!merchant) {
      res.status(401).json({ success: false, error: 'Invalid or expired bearer token' });
      return;
    }

    req.merchant = merchant;
    next();
  };
}

/**
 * Verifies whether an authenticated merchant owns or belongs to `targetStoreId`.
 * Fails closed (returns false) on mismatch, missing store, or lookup errors.
 */
export async function verifyStoreOwnership(
  merchant: MerchantAuthContext | undefined,
  targetStoreId: string | undefined,
  prisma?: PrismaClient
): Promise<boolean> {
  if (!merchant || !targetStoreId) {
    return false;
  }

  const scopedStoreIds = new Set<string>();
  if (merchant.storeId) scopedStoreIds.add(merchant.storeId);
  if (merchant.storeIds) {
    for (const id of merchant.storeIds) {
      scopedStoreIds.add(id);
    }
  }

  if (scopedStoreIds.size > 0) {
    return scopedStoreIds.has(targetStoreId);
  }

  if (!prisma) {
    return false;
  }

  try {
    const store = await prisma.store.findUnique({
      where: { id: targetStoreId },
      select: { id: true, ownerId: true, phone: true },
    });
    if (!store) {
      return false;
    }
    if (store.ownerId && store.ownerId === merchant.merchantId) {
      return true;
    }
    if (merchant.phone && store.phone === merchant.phone) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Express middleware that verifies the authenticated caller owns `req.params[paramName]`.
 */
export function requireStoreOwnership(prisma: PrismaClient, paramName: string = 'storeId') {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (!req.merchant) {
      res.status(401).json({ success: false, error: 'Authentication required' });
      return;
    }

    const targetStoreId = req.params[paramName];
    if (!targetStoreId) {
      res.status(400).json({ success: false, error: `Missing route parameter: ${paramName}` });
      return;
    }

    const allowed = await verifyStoreOwnership(req.merchant, targetStoreId, prisma);
    if (!allowed) {
      res.status(403).json({ success: false, error: 'Forbidden: caller does not own target store' });
      return;
    }

    next();
  };
}

/**
 * Express middleware that verifies `req.body.storeId` (when present or required)
 * belongs to the authenticated caller.
 */
export function requireBodyStoreOwnership(
  prisma: PrismaClient,
  options: { required?: boolean } = {}
) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (!req.merchant) {
      res.status(401).json({ success: false, error: 'Authentication required' });
      return;
    }

    const rawStoreId = req.body?.storeId;
    if (rawStoreId === undefined || rawStoreId === null || rawStoreId === '') {
      if (options.required) {
        res.status(400).json({ success: false, error: 'Field "storeId" is required' });
        return;
      }
      next();
      return;
    }

    if (typeof rawStoreId !== 'string') {
      res.status(400).json({ success: false, error: 'Field "storeId" must be a string' });
      return;
    }

    const allowed = await verifyStoreOwnership(req.merchant, rawStoreId, prisma);
    if (!allowed) {
      res.status(403).json({ success: false, error: 'Forbidden: caller does not own target store' });
      return;
    }

    next();
  };
}
