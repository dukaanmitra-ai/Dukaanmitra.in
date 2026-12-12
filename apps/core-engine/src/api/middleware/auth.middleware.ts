import crypto from 'crypto';
import axios from 'axios';
import { Request, Response, NextFunction } from 'express';
import { PrismaClient } from '@prisma/client';

export const EXPECTED_FIREBASE_PROJECT_ID = 'mvp1-aafa3' as const;

export const RBAC_ROLES = [
  'super_admin',
  'sales_rep',
  'delivery_lead',
  'finance',
  'client',
] as const;

export type RbacRole = (typeof RBAC_ROLES)[number];

export const FINANCIAL_SIGNOFF_ROLES: readonly RbacRole[] = ['super_admin', 'finance'];

export interface AuthenticatedActor {
  uid: string;
  email?: string;
  role: RbacRole;
  storeId?: string;
  projectId: string;
  claims: Record<string, unknown>;
}

export interface AuthenticatedRequest extends Request {
  actor?: AuthenticatedActor;
  idempotencyKey?: string;
}

const GOOGLE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

let cachedCerts: { certs: Record<string, string>; expiresAt: number } | null = null;

function base64UrlDecode(input: string): Buffer {
  const pad = input.length % 4 === 0 ? '' : '='.repeat(4 - (input.length % 4));
  return Buffer.from(input.replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64');
}

export function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

/**
 * Signs an HS256 JWT carrying Firebase-compatible mvp1-aafa3 RBAC claims.
 * Used for internal service-to-service calls and deterministic tests.
 */
export function signRbacToken(
  payload: {
    sub: string;
    email?: string;
    role: RbacRole;
    storeId?: string;
    aud?: string;
    iss?: string;
    exp?: number;
  },
  secret: string = process.env.CORE_AUTH_JWT_SECRET || 'dukaanmitra-core-rbac-secret'
): string {
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = base64UrlEncode(
    JSON.stringify({
      aud: payload.aud ?? EXPECTED_FIREBASE_PROJECT_ID,
      iss: payload.iss ?? `https://securetoken.google.com/${EXPECTED_FIREBASE_PROJECT_ID}`,
      iat: now,
      exp: payload.exp ?? now + 3600,
      sub: payload.sub,
      email: payload.email,
      role: payload.role,
      storeId: payload.storeId,
    })
  );
  const sig = crypto
    .createHmac('sha256', secret)
    .update(`${header}.${body}`)
    .digest();
  return `${header}.${body}.${base64UrlEncode(sig)}`;
}

async function fetchGooglePublicCerts(): Promise<Record<string, string>> {
  if (cachedCerts && Date.now() < cachedCerts.expiresAt) {
    return cachedCerts.certs;
  }
  const response = await axios.get<Record<string, string>>(GOOGLE_CERTS_URL, { timeout: 5000 });
  const cacheControl = String(response.headers['cache-control'] || '');
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/);
  const ttlMs = maxAgeMatch ? Number(maxAgeMatch[1]) * 1000 : 300_000;
  cachedCerts = { certs: response.data, expiresAt: Date.now() + ttlMs };
  return response.data;
}

export function normalizeRbacRole(rawRole: unknown): RbacRole | null {
  if (typeof rawRole !== 'string') return null;
  const normalized = rawRole.trim().toLowerCase();
  if ((RBAC_ROLES as readonly string[]).includes(normalized)) {
    return normalized as RbacRole;
  }
  // Map legacy shop roles to canonical 5-tier RBAC roles
  if (normalized === 'owner' || normalized === 'merchant' || normalized === 'staff') {
    return 'client';
  }
  if (normalized === 'admin' || normalized === 'franchise_admin') {
    return 'super_admin';
  }
  return null;
}

export type TokenVerifier = (token: string) => Promise<AuthenticatedActor>;

export async function verifyFirebaseRbacToken(token: string): Promise<AuthenticatedActor> {
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed bearer token');
  }

  const [headerB64, payloadB64, sigB64] = parts;
  const header = JSON.parse(base64UrlDecode(headerB64).toString('utf8')) as {
    alg?: string;
    kid?: string;
  };
  const payload = JSON.parse(base64UrlDecode(payloadB64).toString('utf8')) as Record<string, unknown>;

  const projectId = String(payload.aud || '');
  const expectedIssuer = `https://securetoken.google.com/${EXPECTED_FIREBASE_PROJECT_ID}`;
  if (projectId !== EXPECTED_FIREBASE_PROJECT_ID || payload.iss !== expectedIssuer) {
    throw new Error(
      `Invalid token project binding: expected Firebase project "${EXPECTED_FIREBASE_PROJECT_ID}"`
    );
  }

  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || payload.exp <= now) {
    throw new Error('Token expired');
  }

  const signingInput = `${headerB64}.${payloadB64}`;
  const signature = base64UrlDecode(sigB64);

  if (header.alg === 'RS256') {
    if (!header.kid) {
      throw new Error('Missing kid header on RS256 Firebase token');
    }
    const certs = await fetchGooglePublicCerts();
    const cert = certs[header.kid];
    if (!cert) {
      throw new Error('Unknown Firebase signing key');
    }
    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(signingInput);
    if (!verifier.verify(cert, signature)) {
      throw new Error('Invalid Firebase RS256 signature');
    }
  } else if (header.alg === 'HS256') {
    const secret = process.env.CORE_AUTH_JWT_SECRET || 'dukaanmitra-core-rbac-secret';
    const expectedSig = crypto.createHmac('sha256', secret).update(signingInput).digest();
    if (signature.length !== expectedSig.length || !crypto.timingSafeEqual(signature, expectedSig)) {
      throw new Error('Invalid HS256 token signature');
    }
  } else {
    throw new Error(`Unsupported JWT algorithm: ${header.alg}`);
  }

  const uid = String(payload.sub || payload.user_id || '');
  if (!uid) {
    throw new Error('Token missing subject (uid)');
  }

  const role = normalizeRbacRole(payload.role);
  if (!role) {
    throw new Error(`Token missing valid 5-tier RBAC role claim (${RBAC_ROLES.join(', ')})`);
  }

  return {
    uid,
    email: typeof payload.email === 'string' ? payload.email : undefined,
    role,
    storeId: typeof payload.storeId === 'string'
      ? payload.storeId
      : typeof payload.shopId === 'string'
        ? payload.shopId
        : undefined,
    projectId,
    claims: payload,
  };
}

export function createRequireAuth(verifier: TokenVerifier = verifyFirebaseRbacToken) {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      res.status(401).json({ success: false, error: 'Unauthorized: Missing Bearer token' });
      return;
    }

    const token = header.slice('Bearer '.length).trim();
    try {
      req.actor = await verifier(token);
      next();
    } catch (error) {
      res.status(401).json({
        success: false,
        error: error instanceof Error ? error.message : 'Unauthorized: Invalid token',
      });
    }
  };
}

export const requireAuth = createRequireAuth();

export function requireRoles(...allowed: RbacRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!req.actor) {
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return;
    }
    if (!allowed.includes(req.actor.role)) {
      res.status(403).json({
        success: false,
        error: `Forbidden: role "${req.actor.role}" lacks required permissions (${allowed.join(', ')})`,
      });
      return;
    }
    next();
  };
}

export function requireStoreScope(storeIdParam: string = 'storeId') {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const actor = req.actor;
    if (!actor) {
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return;
    }
    const targetStoreId = req.params[storeIdParam] || (req.body?.storeId as string | undefined);
    if (
      actor.role === 'client' &&
      targetStoreId &&
      actor.storeId &&
      actor.storeId !== targetStoreId
    ) {
      res.status(403).json({
        success: false,
        error: `Forbidden: client tenant "${actor.storeId}" cannot access store "${targetStoreId}"`,
      });
      return;
    }
    next();
  };
}

export function requireIdempotencyKey(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
) {
  const headerKey =
    (req.headers['idempotency-key'] as string | undefined) ||
    (req.headers['x-idempotency-key'] as string | undefined) ||
    (typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey : undefined);

  if (!headerKey || !headerKey.trim()) {
    res.status(400).json({
      success: false,
      error: 'Missing required Idempotency-Key header or idempotencyKey payload field',
    });
    return;
  }

  req.idempotencyKey = headerKey.trim();
  next();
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
