import crypto from 'crypto';
import { Request, Response, NextFunction, RequestHandler } from 'express';
import { PrismaClient } from '@prisma/client';

export interface AuthUser {
  userId: string;
  role: string;
  storeId?: string;
  storeIds?: string[];
}

export interface AuthenticatedRequest extends Request {
  auth?: AuthUser;
}

export type TokenVerifier = (token: string) => Promise<AuthUser | null> | AuthUser | null;

export interface AuthMiddlewareOptions {
  secret?: string;
  verifyToken?: TokenVerifier;
}

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function base64UrlDecode(input: string): string {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4);
  return Buffer.from(padded, 'base64').toString('utf8');
}

export function resolveAuthSecret(override?: string): string | null {
  const secret = (override ?? process.env.AUTH_JWT_SECRET ?? process.env.APP_SECRET ?? '').trim();
  if (secret) return secret;
  if (process.env.NODE_ENV === 'production') {
    return null;
  }
  return null;
}

/**
 * Signs an HS256 JWT bearer token (used by auth issuance & integration tests).
 */
export function signBearerToken(
  payload: { sub: string; role?: string; storeId?: string; storeIds?: string[]; exp?: number },
  secret: string
): string {
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const nowSec = Math.floor(Date.now() / 1000);
  const body = base64UrlEncode(
    JSON.stringify({
      sub: payload.sub,
      role: payload.role ?? 'owner',
      ...(payload.storeId ? { storeId: payload.storeId } : {}),
      ...(payload.storeIds ? { storeIds: payload.storeIds } : {}),
      iat: nowSec,
      exp: payload.exp ?? nowSec + 3600,
    })
  );
  const signature = base64UrlEncode(
    crypto.createHmac('sha256', secret).update(`${header}.${body}`).digest()
  );
  return `${header}.${body}.${signature}`;
}

/**
 * Verifies an HS256 JWT bearer token using timing-safe HMAC comparison and exp checks.
 */
export function verifyHs256Token(token: string, secret: string): AuthUser | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;
  if (!headerB64 || !payloadB64 || !sigB64) return null;

  let header: { alg?: string };
  let payload: Record<string, any>;
  try {
    header = JSON.parse(base64UrlDecode(headerB64));
    payload = JSON.parse(base64UrlDecode(payloadB64));
  } catch {
    return null;
  }

  if (header?.alg !== 'HS256') return null;

  const expectedSig = base64UrlEncode(
    crypto.createHmac('sha256', secret).update(`${headerB64}.${payloadB64}`).digest()
  );
  const sigBuf = Buffer.from(sigB64, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp === 'number' && payload.exp <= nowSec) {
    return null;
  }

  const userId = typeof payload.sub === 'string'
    ? payload.sub
    : typeof payload.userId === 'string'
      ? payload.userId
      : typeof payload.uid === 'string'
        ? payload.uid
        : '';
  if (!userId) return null;

  const storeId = typeof payload.storeId === 'string' ? payload.storeId : undefined;
  const storeIds = Array.isArray(payload.storeIds)
    ? payload.storeIds.filter((s: unknown): s is string => typeof s === 'string')
    : undefined;

  return {
    userId,
    role: typeof payload.role === 'string' ? payload.role : 'owner',
    storeId,
    storeIds,
  };
}

export function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (!authHeader || typeof authHeader !== 'string') return null;
  const match = authHeader.match(/^Bearer\s+(\S+)$/i);
  return match?.[1]?.trim() || null;
}

export function createAuthMiddleware(options: AuthMiddlewareOptions = {}): RequestHandler {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const token = extractBearerToken(req);
    if (!token) {
      return res.status(401).json({ success: false, error: 'Unauthorized: missing or malformed Bearer token' });
    }

    try {
      let user: AuthUser | null = null;
      if (options.verifyToken) {
        user = await options.verifyToken(token);
      } else {
        const secret = resolveAuthSecret(options.secret);
        if (!secret) {
          return res.status(500).json({ success: false, error: 'Authentication secret is not configured' });
        }
        user = verifyHs256Token(token, secret);
      }

      if (!user) {
        return res.status(401).json({ success: false, error: 'Unauthorized: invalid or expired token' });
      }

      req.auth = user;
      return next();
    } catch {
      return res.status(401).json({ success: false, error: 'Unauthorized: token verification failed' });
    }
  };
}

export async function isAuthorizedForStore(
  prisma: PrismaClient | undefined,
  auth: AuthUser,
  requestedStoreId: string
): Promise<boolean> {
  if (!requestedStoreId) return false;

  const allowedStores = new Set<string>();
  if (auth.storeId) allowedStores.add(auth.storeId);
  if (auth.storeIds) {
    for (const sid of auth.storeIds) allowedStores.add(sid);
  }

  // If the token explicitly restricts store membership, enforce it first
  if (allowedStores.size > 0 && !allowedStores.has(requestedStoreId)) {
    return false;
  }

  // Verify against Store ownership in Prisma when available
  if (prisma?.store && typeof prisma.store.findUnique === 'function') {
    const store = await prisma.store.findUnique({ where: { id: requestedStoreId } });
    if (store) {
      if (store.ownerId && store.ownerId !== auth.userId) {
        return false;
      }
      if (!store.ownerId && allowedStores.size === 0) {
        return false;
      }
      return true;
    }
    // Store record not found: only allow if token explicitly scoped to this storeId
    return allowedStores.has(requestedStoreId);
  }

  return allowedStores.has(requestedStoreId);
}

export function createStoreAccessMiddleware(
  prisma?: PrismaClient,
  opts: { requireStoreId?: boolean } = {}
): RequestHandler {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!req.auth) {
      return res.status(401).json({ success: false, error: 'Unauthorized' });
    }

    const requestedStoreId =
      (typeof req.params?.storeId === 'string' && req.params.storeId.trim()) ||
      (typeof req.body?.storeId === 'string' && req.body.storeId.trim()) ||
      '';

    if (!requestedStoreId) {
      if (opts.requireStoreId) {
        return res.status(403).json({ success: false, error: 'Forbidden: missing store scope' });
      }
      return next();
    }

    const authorized = await isAuthorizedForStore(prisma, req.auth, requestedStoreId);
    if (!authorized) {
      return res.status(403).json({ success: false, error: 'Forbidden: not authorized for this store' });
    }

    return next();
  };
}
