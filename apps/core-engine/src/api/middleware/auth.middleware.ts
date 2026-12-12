import crypto from 'crypto';
import { NextFunction, Request, Response } from 'express';
import { PrismaClient } from '@prisma/client';
import {
  hasAnyRole,
  normalizeRole,
  type AccountStatus,
  type CanonicalRole,
} from '@dukaanmitra/rbac';

export interface MerchantAuthContext {
  merchantId: string;
  phone?: string;
  storeId?: string;
  storeIds?: string[];
  role?: string;
  claims: Record<string, unknown>;
}

export interface VerifiedUserClaims {
  uid: string;
  role: CanonicalRole;
  status: AccountStatus;
  shopId?: string;
}

export interface DecodedTokenPayload {
  uid?: string;
  sub?: string;
  role?: unknown;
  status?: unknown;
  shopId?: unknown;
  storeId?: unknown;
  storeIds?: unknown;
  phone?: unknown;
  claims?: Record<string, unknown>;
}

export type TokenVerifier = (token: string) => Promise<DecodedTokenPayload | null>;

export interface AuthenticatedRequest extends Request {
  auth?: VerifiedUserClaims;
}

declare global {
  namespace Express {
    interface Request {
      rawBody?: Buffer;
      merchant?: MerchantAuthContext;
      auth?: VerifiedUserClaims;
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

async function defaultFirebaseTokenVerifier(
  token: string
): Promise<DecodedTokenPayload | null> {
  // 1. If a symmetric HS256 JWT secret is configured, verify signed merchant tokens first
  const jwtSecret = getJwtSecret();
  if (jwtSecret) {
    const merchant = verifyMerchantToken(token, jwtSecret);
    if (merchant) {
      return {
        uid: merchant.merchantId,
        role: merchant.role ?? 'client',
        status: typeof merchant.claims.status === 'string' ? merchant.claims.status : 'active',
        shopId: merchant.storeId ?? merchant.storeIds?.[0],
        storeId: merchant.storeId,
        storeIds: merchant.storeIds,
        phone: merchant.phone,
        claims: merchant.claims,
      };
    }
  }

  // 2. Otherwise verify Firebase ID token via firebase-admin (fail closed on error)
  try {
    // Dynamically load firebase-admin if available in the runtime environment
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const adminApp = require('firebase-admin/app');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const adminAuth = require('firebase-admin/auth');
    if (typeof adminApp.getApps === 'function' && adminApp.getApps().length === 0) {
      if (process.env.FIREBASE_SERVICE_ACCOUNT_KEY) {
        const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_KEY);
        adminApp.initializeApp({
          credential: adminApp.cert(serviceAccount),
        });
      } else {
        adminApp.initializeApp({
          credential: adminApp.applicationDefault(),
        });
      }
    }
    const decoded = await adminAuth.getAuth().verifyIdToken(token);
    return decoded as DecodedTokenPayload;
  } catch {
    return null;
  }
}

export function createAuthMiddleware(options: { verifyToken?: TokenVerifier } = {}) {
  const verifyToken = options.verifyToken ?? defaultFirebaseTokenVerifier;

  return async function requireAuth(
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction
  ) {
    if (req.auth) {
      return next();
    }

    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({
        success: false,
        error: 'Unauthorized: missing or invalid Authorization bearer token',
      });
    }

    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
      return res.status(401).json({
        success: false,
        error: 'Unauthorized: empty bearer token',
      });
    }

    let decoded: DecodedTokenPayload | null = null;
    try {
      decoded = await verifyToken(token);
    } catch {
      decoded = null;
    }

    if (!decoded) {
      return res.status(401).json({
        success: false,
        error: 'Unauthorized: invalid or expired bearer token',
      });
    }

    const uid =
      typeof decoded.uid === 'string' && decoded.uid.trim().length > 0
        ? decoded.uid.trim()
        : typeof decoded.sub === 'string' && decoded.sub.trim().length > 0
        ? decoded.sub.trim()
        : null;

    if (!uid) {
      return res.status(401).json({
        success: false,
        error: 'Unauthorized: token missing user identity',
      });
    }

    // Fail closed: require exact canonical role claim
    const role = normalizeRole(decoded.role, { allowLegacy: false });
    if (!role) {
      return res.status(403).json({
        success: false,
        error: 'Forbidden: missing or unrecognized canonical role claim',
      });
    }

    // Fail closed: require active account status
    const status = decoded.status;
    if (status !== 'active') {
      return res.status(403).json({
        success: false,
        error: `Forbidden: account status '${String(status)}' is not active`,
      });
    }

    const rawShopId = decoded.shopId ?? decoded.storeId;
    const shopId =
      typeof rawShopId === 'string' && rawShopId.trim().length > 0
        ? rawShopId.trim()
        : undefined;

    req.auth = { uid, role, status, shopId };
    req.merchant = {
      merchantId: uid,
      storeId: shopId,
      storeIds: Array.isArray(decoded.storeIds)
        ? decoded.storeIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
        : shopId
        ? [shopId]
        : undefined,
      phone: typeof decoded.phone === 'string' ? decoded.phone : undefined,
      role,
      claims: decoded.claims ?? (decoded as Record<string, unknown>),
    };
    return next();
  };
}

export function requireRoles(...allowedRoles: CanonicalRole[]) {
  return function roleGuard(
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction
  ) {
    if (!req.auth) {
      return res.status(401).json({
        success: false,
        error: 'Unauthorized: authentication required',
      });
    }
    if (!hasAnyRole(req.auth.role, allowedRoles)) {
      return res.status(403).json({
        success: false,
        error: `Forbidden: role '${req.auth.role}' is not permitted for this resource`,
      });
    }
    return next();
  };
}

export type StoreIdResolver = (
  req: AuthenticatedRequest
) => string | null | undefined | Promise<string | null | undefined>;

/**
 * Enforces strict tenant storeId ownership for `client` requests.
 * Non-client internal roles (already authorized via requireRoles) are allowed across stores.
 */
export function requireStoreAccess(resolveStoreId: StoreIdResolver) {
  return async function storeAccessGuard(
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction
  ) {
    if (!req.auth) {
      return res.status(401).json({
        success: false,
        error: 'Unauthorized: authentication required',
      });
    }

    if (req.auth.role !== 'client') {
      return next();
    }

    if (!req.auth.shopId) {
      return res.status(403).json({
        success: false,
        error: 'Forbidden: client token is missing bound shopId claim',
      });
    }

    let targetStoreId: string | null | undefined;
    try {
      targetStoreId = await resolveStoreId(req);
    } catch {
      return res.status(403).json({
        success: false,
        error: 'Forbidden: unable to resolve target store ownership',
      });
    }

    if (!targetStoreId || targetStoreId !== req.auth.shopId) {
      return res.status(403).json({
        success: false,
        error: 'Forbidden: client is not authorized to access this store',
      });
    }

    return next();
  };
}
