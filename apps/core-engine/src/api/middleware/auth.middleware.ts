import crypto from 'crypto';
import { Request, Response, NextFunction, RequestHandler } from 'express';
import { PrismaClient } from '@prisma/client';

export interface MerchantAuthContext {
  merchantId: string;
  phone?: string;
  storeId?: string;
  storeIds?: string[];
  role?: string;
  claims: Record<string, unknown>;
}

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

declare global {
  namespace Express {
    interface Request {
      rawBody?: Buffer;
      merchant?: MerchantAuthContext;
      auth?: AuthUser;
    }
  }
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
  const secret =
    override ??
    process.env.JWT_SECRET ??
    process.env.CORE_ENGINE_JWT_SECRET ??
    process.env.AUTH_JWT_SECRET ??
    process.env.APP_SECRET ??
    '';
  return secret.trim();
}

export function resolveAuthSecret(override?: string): string | null {
  const secret = getJwtSecret(override);
  return secret || null;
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
 * Signs an HS256 JWT bearer token (used by auth issuance & integration tests).
 */
export function signBearerToken(
  payload: { sub: string; role?: string; storeId?: string; storeIds?: string[]; exp?: number },
  secret: string
): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const claims: Record<string, unknown> = {
    sub: payload.sub,
    role: payload.role ?? 'owner',
    ...(payload.storeId ? { storeId: payload.storeId } : {}),
    ...(payload.storeIds ? { storeIds: payload.storeIds } : {}),
    iat: nowSec,
    exp: payload.exp ?? nowSec + 3600,
  };
  return signMerchantToken(claims, secret);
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
    (typeof claims.uid === 'string' && claims.uid) ||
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

export function verifyHs256Token(token: string, secret: string): AuthUser | null {
  const merchant = verifyMerchantToken(token, secret);
  if (!merchant) return null;
  return {
    userId: merchant.merchantId,
    role: merchant.role ?? 'owner',
    storeId: merchant.storeId,
    storeIds: merchant.storeIds,
  };
}

export function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (!authHeader || typeof authHeader !== 'string') return null;
  const match = authHeader.match(/^Bearer\s+(\S+)$/i);
  return match?.[1]?.trim() || null;
}

function attachAuthContexts(req: Request, merchant: MerchantAuthContext): void {
  req.merchant = merchant;
  req.auth = {
    userId: merchant.merchantId,
    role: merchant.role ?? 'owner',
    storeId: merchant.storeId,
    storeIds: merchant.storeIds,
  };
}

/**
 * Express middleware that requires a valid HS256 Bearer token.
 * Fails closed with HTTP 401 when JWT_SECRET is missing/empty or token is invalid.
 */
export function requireMerchantAuth(secretOverride?: string): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    const secret = getJwtSecret(secretOverride);
    if (!secret) {
      res.status(401).json({ success: false, error: 'Authentication not configured' });
      return;
    }

    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({ success: false, error: 'Missing or invalid Authorization header' });
      return;
    }

    const merchant = verifyMerchantToken(token, secret);
    if (!merchant) {
      res.status(401).json({ success: false, error: 'Invalid or expired bearer token' });
      return;
    }

    attachAuthContexts(req, merchant);
    next();
  };
}

export function createAuthMiddleware(options: AuthMiddlewareOptions = {}): RequestHandler {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const token = extractBearerToken(req);
    if (!token) {
      return res.status(401).json({ success: false, error: 'Unauthorized: missing or malformed Bearer token' });
    }

    try {
      if (options.verifyToken) {
        const user = await options.verifyToken(token);
        if (!user) {
          return res.status(401).json({ success: false, error: 'Unauthorized: invalid or expired token' });
        }
        attachAuthContexts(req, {
          merchantId: user.userId,
          role: user.role,
          storeId: user.storeId,
          storeIds: user.storeIds,
          claims: { sub: user.userId, role: user.role, storeId: user.storeId, storeIds: user.storeIds },
        });
        return next();
      }

      const secret = getJwtSecret(options.secret);
      if (!secret) {
        return res.status(401).json({ success: false, error: 'Authentication not configured' });
      }
      const merchant = verifyMerchantToken(token, secret);
      if (!merchant) {
        return res.status(401).json({ success: false, error: 'Unauthorized: invalid or expired token' });
      }

      attachAuthContexts(req, merchant);
      return next();
    } catch {
      return res.status(401).json({ success: false, error: 'Unauthorized: token verification failed' });
    }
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

export async function isAuthorizedForStore(
  prisma: PrismaClient | undefined,
  auth: AuthUser,
  requestedStoreId: string
): Promise<boolean> {
  return verifyStoreOwnership(
    {
      merchantId: auth.userId,
      role: auth.role,
      storeId: auth.storeId,
      storeIds: auth.storeIds,
      claims: {},
    },
    requestedStoreId,
    prisma
  );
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

export function createStoreAccessMiddleware(
  prisma?: PrismaClient,
  opts: { requireStoreId?: boolean } = {}
): RequestHandler {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const merchant = req.merchant ?? (req.auth ? {
      merchantId: req.auth.userId,
      role: req.auth.role,
      storeId: req.auth.storeId,
      storeIds: req.auth.storeIds,
      claims: {},
    } : undefined);
    if (!merchant) {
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

    const authorized = await verifyStoreOwnership(merchant, requestedStoreId, prisma);
    if (!authorized) {
      return res.status(403).json({ success: false, error: 'Forbidden: not authorized for this store' });
    }

    return next();
  };
}
