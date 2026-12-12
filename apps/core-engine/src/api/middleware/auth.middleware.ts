import crypto from 'crypto';
import axios from 'axios';
import { Request, Response, NextFunction } from 'express';
import { PrismaClient } from '@prisma/client';
import {
  CanonicalRole,
  hasCoreEnginePermission,
  isCanonicalRole,
  isSessionRevoked,
  toEpochSeconds,
} from '../../core/security/rbac-policy';

export interface MerchantAuthContext {
  merchantId: string;
  phone?: string;
  storeId?: string;
  storeIds?: string[];
  tenantIds?: string[];
  territoryIds?: string[];
  tenantLookupRequired?: boolean;
  sessionRevokedAt?: number;
  role?: CanonicalRole;
  authProvider?: 'firebase' | 'jwt';
  claims: Record<string, unknown>;
}

export interface FirebaseVerifyOptions {
  projectId?: string;
  publicKeys?: Record<string, string>;
}

declare global {
  namespace Express {
    interface Request {
      rawBody?: Buffer;
      merchant?: MerchantAuthContext;
    }
  }
}

const FIREBASE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

let cachedFirebaseCerts: { certs: Record<string, string>; expiresAt: number } | null = null;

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

function getFirebaseProjectId(override?: string): string {
  return (
    override ??
    process.env.FIREBASE_PROJECT_ID ??
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ??
    ''
  ).trim();
}

function extractStringArray(val: unknown): string[] | undefined {
  if (!Array.isArray(val)) return undefined;
  const filtered = val.filter((id): id is string => typeof id === 'string' && id.trim().length > 0);
  return filtered.length > 0 ? filtered : undefined;
}

function buildContextFromClaims(
  claims: Record<string, unknown>,
  provider: 'firebase' | 'jwt'
): MerchantAuthContext | null {
  const sessionRevokedAt = toEpochSeconds(claims.sessionRevokedAt) ?? undefined;
  const tokenTime = toEpochSeconds(claims.auth_time ?? claims.iat);
  if (sessionRevokedAt !== undefined && isSessionRevoked(tokenTime, sessionRevokedAt)) {
    return null;
  }

  const merchantId =
    (typeof claims.sub === 'string' && claims.sub) ||
    (typeof claims.uid === 'string' && claims.uid) ||
    (typeof claims.merchantId === 'string' && claims.merchantId) ||
    (typeof claims.userId === 'string' && claims.userId) ||
    '';

  const storeId =
    (typeof claims.storeId === 'string' && claims.storeId) ||
    (typeof claims.shopId === 'string' && claims.shopId) ||
    undefined;

  const storeIds = extractStringArray(claims.storeIds);
  const tenantIds = extractStringArray(claims.tenantIds);
  const territoryIds = extractStringArray(claims.territoryIds);
  const tenantLookupRequired = claims.tenantLookupRequired === true;
  const phone =
    (typeof claims.phone === 'string' && claims.phone) ||
    (typeof claims.phone_number === 'string' && claims.phone_number) ||
    undefined;

  let role: CanonicalRole | undefined;
  if (isCanonicalRole(claims.role)) {
    role = claims.role;
  } else if (provider === 'jwt' && claims.role === undefined) {
    // Legacy HS256 tokens without an explicit role claim default to store-scoped client
    role = 'client';
  }

  const mergedTenantIds = Array.from(
    new Set([...(tenantIds || []), ...(storeIds || []), ...(storeId ? [storeId] : [])])
  );

  if (!merchantId && mergedTenantIds.length === 0) {
    return null;
  }

  return {
    merchantId: merchantId || mergedTenantIds[0],
    phone,
    storeId: storeId || mergedTenantIds[0],
    storeIds: mergedTenantIds.length > 0 ? mergedTenantIds : undefined,
    tenantIds: mergedTenantIds.length > 0 ? mergedTenantIds : undefined,
    territoryIds,
    tenantLookupRequired,
    sessionRevokedAt,
    role,
    authProvider: provider,
    claims,
  };
}

/**
 * Sign an HS256 JWT for merchant authentication (useful for tests & service tokens).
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
 * Sign an RS256 Firebase-compatible ID token (for tests).
 */
export function signFirebaseTestToken(
  payload: Record<string, unknown>,
  privateKey: crypto.KeyLike,
  options: { projectId: string; kid: string; expiresInSeconds?: number }
): string {
  const now = Math.floor(Date.now() / 1000);
  const exp = now + (options.expiresInSeconds ?? 3600);
  const header = Buffer.from(
    JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: options.kid })
  ).toString('base64url');
  const body = Buffer.from(
    JSON.stringify({
      iss: `https://securetoken.google.com/${options.projectId}`,
      aud: options.projectId,
      iat: now,
      auth_time: now,
      exp,
      ...payload,
    })
  ).toString('base64url');
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${body}`);
  const signature = signer.sign(privateKey).toString('base64url');
  return `${header}.${body}.${signature}`;
}

/**
 * Verify an HS256 JWT using constant-time signature comparison.
 * Returns null on any malformed, invalid, expired, or revoked token.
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

  return buildContextFromClaims(claims, 'jwt');
}

async function resolveFirebasePublicKey(
  kid: string,
  options?: FirebaseVerifyOptions
): Promise<string | null> {
  if (options?.publicKeys && typeof options.publicKeys[kid] === 'string') {
    return options.publicKeys[kid];
  }

  const envKeys = process.env.FIREBASE_PUBLIC_KEYS_JSON;
  if (envKeys && envKeys.trim()) {
    try {
      const parsed = JSON.parse(envKeys) as Record<string, string>;
      if (typeof parsed[kid] === 'string' && parsed[kid].trim()) {
        return parsed[kid];
      }
    } catch {
      return null;
    }
  }

  const nowMs = Date.now();
  if (cachedFirebaseCerts && cachedFirebaseCerts.expiresAt > nowMs) {
    return cachedFirebaseCerts.certs[kid] ?? null;
  }

  try {
    const response = await axios.get<Record<string, string>>(FIREBASE_CERTS_URL, { timeout: 5000 });
    const cacheControl = String(response.headers['cache-control'] || '');
    const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
    const maxAgeSeconds = maxAgeMatch ? Number(maxAgeMatch[1]) : 3600;
    cachedFirebaseCerts = {
      certs: response.data,
      expiresAt: nowMs + Math.max(60, maxAgeSeconds) * 1000,
    };
    return response.data[kid] ?? null;
  } catch {
    return null;
  }
}

/**
 * Verify a Firebase Auth RS256 ID token against Firebase public keys / x509 certs.
 * Fails closed (returns null) when projectId or keys are missing, or token is invalid/expired/revoked.
 */
export async function verifyFirebaseIdToken(
  token: string,
  options?: FirebaseVerifyOptions
): Promise<MerchantAuthContext | null> {
  const projectId = getFirebaseProjectId(options?.projectId);
  if (!projectId || !token) {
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

  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
    return null;
  }

  const now = Math.floor(Date.now() / 1000);
  if (typeof claims.exp !== 'number' || claims.exp <= now) {
    return null;
  }
  if (typeof claims.iat !== 'number' || claims.iat > now + 60) {
    return null;
  }
  if (claims.aud !== projectId) {
    return null;
  }
  if (claims.iss !== `https://securetoken.google.com/${projectId}`) {
    return null;
  }
  if (typeof claims.sub !== 'string' || !claims.sub.trim()) {
    return null;
  }

  const keyPem = await resolveFirebasePublicKey(header.kid, options);
  if (!keyPem) {
    return null;
  }

  let sigBuf: Buffer;
  try {
    sigBuf = Buffer.from(signatureB64, 'base64url');
  } catch {
    return null;
  }

  let verified = false;
  try {
    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(`${headerB64}.${payloadB64}`);
    verified = verifier.verify(keyPem, sigBuf);
  } catch {
    verified = false;
  }

  if (!verified) {
    return null;
  }

  return buildContextFromClaims(claims, 'firebase');
}

function peekTokenAlgorithm(token: string): string | null {
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[0]) return null;
  try {
    const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')) as Record<string, unknown>;
    return typeof header.alg === 'string' ? header.alg : null;
  } catch {
    return null;
  }
}

/**
 * Express middleware that requires a valid Firebase RS256 ID token or HS256 Bearer token.
 * Fails closed with HTTP 401 when credentials are missing/unconfigured or token is invalid/expired/revoked.
 */
export function requireMerchantAuth(
  secretOverride?: string,
  firebaseOptions?: FirebaseVerifyOptions
) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const secret = getJwtSecret(secretOverride);
    const projectId = getFirebaseProjectId(firebaseOptions?.projectId);

    if (!secret && !projectId) {
      res.status(401).json({ success: false, error: 'Authentication not configured' });
      return;
    }

    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ success: false, error: 'Missing or invalid Authorization header' });
      return;
    }

    const token = authHeader.slice('Bearer '.length).trim();
    const alg = peekTokenAlgorithm(token);

    let merchant: MerchantAuthContext | null = null;
    if (alg === 'RS256' && projectId) {
      merchant = await verifyFirebaseIdToken(token, firebaseOptions);
    } else if (alg === 'HS256' && secret) {
      merchant = verifyMerchantToken(token, secret);
    }

    if (!merchant) {
      res.status(401).json({ success: false, error: 'Invalid, expired, or revoked bearer token' });
      return;
    }

    req.merchant = merchant;
    next();
  };
}

/**
 * Express middleware that enforces the shared five-tier RBAC matrix for `core-engine`.
 */
export function requirePermission(action: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.merchant) {
      res.status(401).json({ success: false, error: 'Authentication required' });
      return;
    }

    if (!hasCoreEnginePermission(action, req.merchant.role)) {
      res.status(403).json({
        success: false,
        error: `Forbidden: role '${req.merchant.role ?? 'none'}' is not permitted for '${action}'`,
      });
      return;
    }

    next();
  };
}

/**
 * Verifies whether an authenticated caller owns or is assigned to `targetStoreId`.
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

  if (merchant.role === 'super_admin') {
    return true;
  }

  const scopedStoreIds = new Set<string>();
  if (merchant.storeId) scopedStoreIds.add(merchant.storeId);
  if (merchant.storeIds) {
    for (const id of merchant.storeIds) {
      scopedStoreIds.add(id);
    }
  }
  if (merchant.tenantIds) {
    for (const id of merchant.tenantIds) {
      scopedStoreIds.add(id);
    }
  }

  if (scopedStoreIds.size > 0 && !merchant.tenantLookupRequired) {
    return scopedStoreIds.has(targetStoreId);
  }

  if (scopedStoreIds.has(targetStoreId)) {
    return true;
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
 * Express middleware that verifies the authenticated caller owns or is assigned to `req.params[paramName]`.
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
