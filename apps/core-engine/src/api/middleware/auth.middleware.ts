import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';

export type UserRole = 'owner' | 'manager' | 'staff' | 'viewer' | 'admin';

export interface AuthClaims {
  sub: string;
  tenantId: string;
  role: UserRole;
  exp: number;
  iat?: number;
}

export interface AuthenticatedRequest extends Request {
  auth?: AuthClaims;
  rawBody?: Buffer;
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

export function getJwtSecret(): string | null {
  const raw = (process.env.JWT_SECRET || '').trim();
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

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ success: false, error: 'Missing or invalid Authorization header' });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ success: false, error: 'Empty bearer token' });
    return;
  }

  try {
    req.auth = verifyJwt(token);
    next();
  } catch (err) {
    res.status(401).json({
      success: false,
      error: err instanceof Error ? err.message : 'Unauthorized',
    });
  }
}

export function requireRoles(...allowed: UserRole[]) {
  const allowedSet = new Set<UserRole>(allowed);
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.auth) {
      res.status(401).json({ success: false, error: 'Authentication required' });
      return;
    }
    if (!allowedSet.has(req.auth.role)) {
      res.status(403).json({
        success: false,
        error: `Role '${req.auth.role}' is not authorized for this action`,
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

export function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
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
  const expectedHex = crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex');

  return constantTimeEquals(expectedHex, providedHex);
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

  if (secretHeader && constantTimeEquals(secretHeader.trim(), secret)) {
    next();
    return;
  }

  const sigHeader = req.headers['x-openwa-signature'] as string | undefined;
  const rawBody = req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}), 'utf8');
  if (sigHeader && verifyMetaSignature(rawBody, sigHeader, secret)) {
    next();
    return;
  }

  res.status(401).json({ success: false, error: 'Invalid OpenWA webhook secret or signature' });
}

function parseBecknAuthHeader(headerValue: string): Record<string, string> | null {
  const trimmed = headerValue.trim();
  if (!trimmed.startsWith('Signature ')) return null;
  const body = trimmed.slice('Signature '.length);
  const fields: Record<string, string> = {};
  const regex = /([a-zA-Z0-9_]+)="([^"]*)"/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(body)) !== null) {
    fields[match[1]] = match[2];
  }
  return fields;
}

function resolveOndcPublicKey(keyId: string): crypto.KeyObject | null {
  let rawKey: string | undefined;

  const keysJson = (process.env.ONDC_SUBSCRIBER_PUBLIC_KEYS || '').trim();
  if (keysJson) {
    try {
      const parsed = JSON.parse(keysJson) as Record<string, string>;
      const subscriberId = keyId.split('|')[0];
      rawKey = parsed[keyId] || parsed[subscriberId];
    } catch {
      return null;
    }
  }

  if (!rawKey) {
    rawKey = (process.env.ONDC_SIGNING_PUBLIC_KEY || '').trim() || undefined;
  }

  if (!rawKey) return null;

  try {
    if (rawKey.includes('BEGIN PUBLIC KEY')) {
      return crypto.createPublicKey(rawKey);
    }
    const keyBytes = Buffer.from(rawKey, 'base64');
    if (keyBytes.length === 32) {
      // Wrap raw 32-byte Ed25519 public key in SPKI DER header
      const spkiPrefix = Buffer.from('302a300506032b6570032100', 'hex');
      return crypto.createPublicKey({
        key: Buffer.concat([spkiPrefix, keyBytes]),
        format: 'der',
        type: 'spki',
      });
    }
    return crypto.createPublicKey({ key: keyBytes, format: 'der', type: 'spki' });
  } catch {
    return null;
  }
}

/**
 * Verifies ONDC Beckn v1.2 Ed25519 Authorization header signature against raw request body.
 * Fails closed with HTTP 401 on missing/malformed/expired/invalid signatures or missing keys.
 */
export function requireOndcSignature(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  const authHeader = req.headers.authorization;
  if (!authHeader) {
    res.status(401).json({ error: 'Missing ONDC Authorization signature header' });
    return;
  }

  const parsed = parseBecknAuthHeader(authHeader);
  if (!parsed || !parsed.keyId || !parsed.signature || !parsed.created || !parsed.expires) {
    res.status(401).json({ error: 'Malformed ONDC Authorization signature header' });
    return;
  }

  if ((parsed.algorithm || '').toLowerCase() !== 'ed25519') {
    res.status(401).json({ error: 'Unsupported ONDC signature algorithm' });
    return;
  }

  const created = Number(parsed.created);
  const expires = Number(parsed.expires);
  const now = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(created) || !Number.isFinite(expires) || expires <= now || created > now + 300) {
    res.status(401).json({ error: 'ONDC signature expired or invalid timestamp' });
    return;
  }

  const publicKey = resolveOndcPublicKey(parsed.keyId);
  if (!publicKey) {
    res.status(401).json({ error: 'ONDC subscriber public key not configured' });
    return;
  }

  const rawBody = req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}), 'utf8');
  const digest = crypto.createHash('blake2b512').update(rawBody).digest('base64');
  const signingString = `(created): ${parsed.created}\n(expires): ${parsed.expires}\ndigest: BLAKE-512=${digest}`;

  try {
    const signatureBuf = Buffer.from(parsed.signature, 'base64');
    const valid = crypto.verify(null, Buffer.from(signingString, 'utf8'), publicKey, signatureBuf);
    if (!valid) {
      res.status(401).json({ error: 'Invalid ONDC Ed25519 signature' });
      return;
    }
    next();
  } catch {
    res.status(401).json({ error: 'ONDC Ed25519 signature verification failed' });
  }
}
