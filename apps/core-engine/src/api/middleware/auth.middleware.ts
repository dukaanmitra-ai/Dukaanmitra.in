import crypto from 'crypto';
import axios from 'axios';
import { Request, Response, NextFunction } from 'express';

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
