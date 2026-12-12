import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { PrismaClient } from '@prisma/client';

export type UserRole = 'owner' | 'manager' | 'staff' | 'viewer' | 'admin';

export interface AuthClaims {
  sub: string;
  tenantId: string;
  role: UserRole;
  exp: number;
  iat?: number;
}

export interface MerchantAuthContext {
  merchantId: string;
  phone?: string;
  storeId?: string;
  storeIds?: string[];
  role?: string;
  claims: Record<string, unknown>;
}

export interface AuthenticatedRequest extends Request {
  auth?: AuthClaims;
  rawBody?: Buffer;
}

declare global {
  namespace Express {
    interface Request {
      rawBody?: Buffer;
      merchant?: MerchantAuthContext;
      auth?: AuthClaims;
    }
  }
}

const VALID_ROLES = new Set<string>(['owner', 'manager', 'staff', 'viewer', 'admin']);
const INSECURE_DEFAULT_SECRETS = new Set<string>([
  '',
  'dev-only-change-me',
  'default_verify_token',
  'replace-with-a-long-random-secret',
]);

export function isProductionEnv(): boolean {
  const env = (process.env.NODE_ENV || process.env.ENVIRONMENT || '').toLowerCase();
  return env === 'production';
}

export function getJwtSecret(override?: string): string | null {
  const raw = (override ?? process.env.JWT_SECRET ?? process.env.CORE_ENGINE_JWT_SECRET ?? '').trim();
  if (!raw) return null;
  if (isProductionEnv() && INSECURE_DEFAULT_SECRETS.has(raw)) {
    return null;
  }
  return raw;
}

export function assertProductionSecrets(): void {
  if (!isProductionEnv()) return;
  if (!getJwtSecret()) {
    throw new Error('FATAL: JWT_SECRET must be set to a strong non-default value in production');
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

export function constantTimeEquals(a: string, b: string): boolean {
  return timingSafeEqualString(a, b);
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

function base64UrlEncode(input: Buffer | string): string {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input, 'utf8');
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function base64UrlDecode(input: string): Buffer {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  return Buffer.from(normalized + pad, 'base64');
}

export function signJwt(
  payload: { sub: string; tenant_id: string; role: UserRole; exp?: number },
  secretOverride?: string,
  ttlSeconds = 900
): string {
  const secret = secretOverride ?? getJwtSecret();
  if (!secret) {
    throw new Error('JWT_SECRET is not configured');
  }
  const now = Math.floor(Date.now() / 1000);
  const fullPayload = {
    sub: payload.sub,
    tenant_id: payload.tenant_id,
    role: payload.role,
    iat: now,
    exp: payload.exp ?? now + ttlSeconds,
  };
  const headerB64 = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payloadB64 = base64UrlEncode(JSON.stringify(fullPayload));
  const signingInput = `${headerB64}.${payloadB64}`;
  const signature = crypto.createHmac('sha256', secret).update(signingInput).digest();
  return `${signingInput}.${base64UrlEncode(signature)}`;
}

export function verifyJwt(token: string, secretOverride?: string): AuthClaims {
  const secret = secretOverride ?? getJwtSecret();
  if (!secret) {
    throw new Error('JWT signing key is not configured');
  }

  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed JWT');
  }

  const [headerB64, payloadB64, sigB64] = parts;
  let header: any;
  let payload: any;
  try {
    header = JSON.parse(base64UrlDecode(headerB64).toString('utf8'));
    payload = JSON.parse(base64UrlDecode(payloadB64).toString('utf8'));
  } catch {
    throw new Error('Invalid JWT encoding');
  }

  if (!header || header.alg !== 'HS256') {
    throw new Error('Unsupported JWT algorithm');
  }

  const signingInput = `${headerB64}.${payloadB64}`;
  const expectedSig = crypto.createHmac('sha256', secret).update(signingInput).digest();
  const actualSig = base64UrlDecode(sigB64);

  if (actualSig.length !== expectedSig.length || !crypto.timingSafeEqual(actualSig, expectedSig)) {
    throw new Error('Invalid JWT signature');
  }

  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || payload.exp <= now) {
    throw new Error('JWT expired');
  }

  if (
    typeof payload.sub !== 'string' || !payload.sub.trim() ||
    typeof payload.tenant_id !== 'string' || !payload.tenant_id.trim() ||
    typeof payload.role !== 'string' || !VALID_ROLES.has(payload.role)
  ) {
    throw new Error('Missing or invalid JWT claims');
  }

  return {
    sub: payload.sub,
    tenantId: payload.tenant_id,
    role: payload.role as UserRole,
    exp: payload.exp,
    iat: typeof payload.iat === 'number' ? payload.iat : undefined,
  };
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
 * Accepts both shared cross-service claims (`tenant_id`, `role`) and merchant claims (`storeId`, `storeIds`).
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

  const storeId =
    (typeof claims.storeId === 'string' && claims.storeId ? claims.storeId : undefined) ||
    (typeof claims.tenant_id === 'string' && claims.tenant_id ? claims.tenant_id : undefined);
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

function toAuthClaims(merchant: MerchantAuthContext): AuthClaims {
  const rawRole = merchant.role && VALID_ROLES.has(merchant.role) ? (merchant.role as UserRole) : 'owner';
  const exp = typeof merchant.claims.exp === 'number' ? merchant.claims.exp : Math.floor(Date.now() / 1000) + 3600;
  const iat = typeof merchant.claims.iat === 'number' ? merchant.claims.iat : undefined;
  return {
    sub: merchant.merchantId,
    tenantId: merchant.storeId || merchant.storeIds?.[0] || '',
    role: rawRole,
    exp,
    iat,
  };
}

/**
 * Express middleware that requires a valid HS256 Bearer token.
 * Populates both `req.merchant` and `req.auth` so RBAC and store-ownership guards interoperate.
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
    req.auth = toAuthClaims(merchant);
    next();
  };
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  requireMerchantAuth()(req, res, next);
}

export function requireRoles(...allowed: UserRole[]) {
  const allowedSet = new Set<UserRole>(allowed);
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    const auth = req.auth;
    if (!auth) {
      res.status(401).json({ success: false, error: 'Authentication required' });
      return;
    }
    if (!allowedSet.has(auth.role)) {
      res.status(403).json({
        success: false,
        error: `Role '${auth.role}' is not authorized for this action`,
      });
      return;
    }
    next();
  };
}

export function requireTenantMatch(
  extractStoreId: (req: AuthenticatedRequest) => string | undefined | null
) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.auth) {
      res.status(401).json({ success: false, error: 'Authentication required' });
      return;
    }
    const targetStoreId = extractStoreId(req);
    if (!targetStoreId) {
      res.status(400).json({ success: false, error: 'storeId is required' });
      return;
    }
    if (req.auth.role !== 'admin' && req.auth.tenantId !== targetStoreId) {
      res.status(403).json({
        success: false,
        error: 'Cross-tenant access denied',
      });
      return;
    }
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

  if (merchant.role === 'admin') {
    return true;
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

/**
 * Verifies Meta WhatsApp Cloud API X-Hub-Signature-256 HMAC-SHA256 header.
 * Fails closed when secret is missing or signature does not match.
 */
export function verifyMetaSignature(
  rawBody: Buffer | undefined,
  signatureHeader: string | undefined,
  appSecret: string
): boolean {
  if (!appSecret || !rawBody || !signatureHeader) return false;
  if (!signatureHeader.startsWith('sha256=')) return false;

  const providedHex = signatureHeader.slice('sha256='.length).trim();
  return verifyHmacSha256Hex(rawBody, appSecret, providedHex);
}

/**
 * Verifies OpenWA webhook requests using shared secret header or HMAC-SHA256 signature.
 * Fails closed when OPENWA_WEBHOOK_SECRET is unset.
 */
export function requireOpenWaWebhookSecret(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  const secret = (process.env.OPENWA_WEBHOOK_SECRET || '').trim();
  if (!secret) {
    res.status(401).json({ success: false, error: 'OpenWA webhook secret is not configured' });
    return;
  }

  const secretHeader =
    (req.headers['x-openwa-secret'] as string | undefined) ||
    (req.headers['x-webhook-secret'] as string | undefined);

  if (secretHeader && timingSafeEqualString(secretHeader.trim(), secret)) {
    next();
    return;
  }

  const sigHeader =
    (req.headers['x-openwa-signature'] as string | undefined) ||
    (req.headers['x-webhook-signature'] as string | undefined);
  if (sigHeader && req.rawBody && Buffer.isBuffer(req.rawBody)) {
    const trimmed = sigHeader.trim();
    const providedHex = trimmed.startsWith('sha256=') ? trimmed.slice('sha256='.length).trim() : trimmed;
    if (verifyHmacSha256Hex(req.rawBody, secret, providedHex)) {
      next();
      return;
    }
  }

  res.status(401).json({ success: false, error: 'Invalid OpenWA webhook secret or signature' });
}
