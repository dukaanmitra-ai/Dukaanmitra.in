import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Request, Response, NextFunction, RequestHandler } from 'express';

export type CanonicalRole =
  | 'super_admin'
  | 'sales_rep'
  | 'delivery_lead'
  | 'finance'
  | 'client';

export interface AuthClaims {
  uid: string;
  role: CanonicalRole;
  shopId?: string;
  email?: string;
  exp?: number;
}

export interface RbacPolicyContract {
  version: string;
  roles: CanonicalRole[];
  blockedSystemActors: string[];
  routePermissions: Record<string, CanonicalRole[]>;
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthClaims;
      rawBody?: Buffer;
    }
  }
}

function loadCanonicalPolicy(): RbacPolicyContract {
  const candidates = [
    path.resolve(__dirname, '../../../../../packages/rbac-contract/policy.json'),
    path.resolve(__dirname, '../../../../packages/rbac-contract/policy.json'),
    path.resolve(process.cwd(), 'packages/rbac-contract/policy.json'),
    path.resolve(process.cwd(), '../../packages/rbac-contract/policy.json'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return JSON.parse(fs.readFileSync(candidate, 'utf-8')) as RbacPolicyContract;
    }
  }
  throw new Error('Canonical RBAC policy.json not found in packages/rbac-contract');
}

export const RBAC_POLICY: RbacPolicyContract = loadCanonicalPolicy();
const CANONICAL_ROLE_SET = new Set<string>(RBAC_POLICY.roles);
const BLOCKED_ACTOR_SET = new Set<string>(
  RBAC_POLICY.blockedSystemActors.map((r) => r.toLowerCase())
);

export function isCanonicalRole(role: unknown): role is CanonicalRole {
  return typeof role === 'string' && CANONICAL_ROLE_SET.has(role);
}

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(input: string): Buffer {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + '='.repeat(padLen), 'base64');
}

/**
 * Signs a compact HS256 JWT containing canonical RBAC claims.
 * Used for tests and service-to-service signed claims when Firebase Admin is not configured.
 */
export function signRbacToken(
  payload: Record<string, unknown>,
  secret: string
): string {
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = base64UrlEncode(JSON.stringify(payload));
  const signature = base64UrlEncode(
    crypto.createHmac('sha256', secret).update(`${header}.${body}`).digest()
  );
  return `${header}.${body}.${signature}`;
}

/**
 * Verifies an HS256 JWT token using constant-time HMAC comparison.
 */
export function verifyHs256Token(
  token: string,
  secret: string
): Record<string, unknown> {
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed JWT token');
  }
  const [headerB64, payloadB64, signatureB64] = parts;
  const expectedSig = base64UrlEncode(
    crypto.createHmac('sha256', secret).update(`${headerB64}.${payloadB64}`).digest()
  );

  const sigBuf = Buffer.from(signatureB64);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    throw new Error('Invalid token signature');
  }

  const decoded = JSON.parse(base64UrlDecode(payloadB64).toString('utf-8')) as Record<
    string,
    unknown
  >;

  if (typeof decoded.exp === 'number' && Math.floor(Date.now() / 1000) >= decoded.exp) {
    throw new Error('Token expired');
  }

  return decoded;
}

export type TokenVerifier = (
  token: string
) => Promise<Record<string, unknown>> | Record<string, unknown>;

export interface AuthMiddlewareOptions {
  verifyToken?: TokenVerifier;
  jwtSecret?: string;
  publicPaths?: string[];
}

/**
 * Verifies Bearer token and enforces that the token carries a valid canonical five-tier role claim.
 * Denies by default (401 on missing/invalid token, 403 on missing/unrecognized role claim).
 */
export function createAuthMiddleware(options: AuthMiddlewareOptions = {}): RequestHandler {
  const publicPaths = new Set(options.publicPaths ?? ['/health', '/info']);

  return async (req: Request, res: Response, next: NextFunction) => {
    if (publicPaths.has(req.path)) {
      return next();
    }

    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({
        success: false,
        error: 'Authentication required: missing Bearer token',
      });
    }

    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
      return res.status(401).json({
        success: false,
        error: 'Authentication required: empty Bearer token',
      });
    }

    let decoded: Record<string, unknown>;
    try {
      if (options.verifyToken) {
        decoded = await options.verifyToken(token);
      } else {
        const secret = options.jwtSecret ?? process.env.RBAC_JWT_SECRET;
        if (!secret) {
          return res.status(401).json({
            success: false,
            error: 'Authentication verifier is not configured',
          });
        }
        decoded = verifyHs256Token(token, secret);
      }
    } catch (err) {
      return res.status(401).json({
        success: false,
        error: err instanceof Error ? err.message : 'Invalid or expired token',
      });
    }

    const rawRole = decoded.role;
    if (
      typeof rawRole !== 'string' ||
      BLOCKED_ACTOR_SET.has(rawRole.toLowerCase()) ||
      !isCanonicalRole(rawRole)
    ) {
      return res.status(403).json({
        success: false,
        error: 'Access denied: token lacks a recognized five-tier canonical role claim',
      });
    }

    const uid =
      (typeof decoded.uid === 'string' && decoded.uid) ||
      (typeof decoded.sub === 'string' && decoded.sub) ||
      'unknown';

    req.auth = {
      uid,
      role: rawRole,
      shopId: typeof decoded.shopId === 'string' ? decoded.shopId : undefined,
      email: typeof decoded.email === 'string' ? decoded.email : undefined,
      exp: typeof decoded.exp === 'number' ? decoded.exp : undefined,
    };

    return next();
  };
}

export interface RequireRolesOptions {
  enforceShopScope?: boolean;
}

/**
 * Enforces five-tier RBAC boundaries per route and tenant shopId isolation for `client` tokens.
 */
export function requireRoles(
  allowedRoles: CanonicalRole[],
  options: RequireRolesOptions = {}
): RequestHandler {
  const allowedSet = new Set<CanonicalRole>(allowedRoles);

  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.auth) {
      return res.status(401).json({
        success: false,
        error: 'Authentication required',
      });
    }

    if (!isCanonicalRole(req.auth.role) || !allowedSet.has(req.auth.role)) {
      return res.status(403).json({
        success: false,
        error: `Forbidden: role '${req.auth.role}' is not authorized for this endpoint`,
      });
    }

    if (options.enforceShopScope && req.auth.role === 'client') {
      const requestedShopId =
        req.params?.storeId ||
        (typeof req.body?.storeId === 'string' ? req.body.storeId : undefined) ||
        (typeof req.body?.shopId === 'string' ? req.body.shopId : undefined);

      if (!req.auth.shopId) {
        return res.status(403).json({
          success: false,
          error: 'Forbidden: client token is missing required shopId claim',
        });
      }

      if (requestedShopId && requestedShopId !== req.auth.shopId) {
        return res.status(403).json({
          success: false,
          error: `Forbidden: client token scoped to '${req.auth.shopId}' cannot access shop '${requestedShopId}'`,
        });
      }
    }

    return next();
  };
}

export function requireRoutePermission(
  routeKey: string,
  options: RequireRolesOptions = {}
): RequestHandler {
  const allowedRoles = RBAC_POLICY.routePermissions[routeKey] ?? [];
  return requireRoles(allowedRoles, options);
}

export interface WebhookHmacOptions {
  headerName: string;
  secret?: string;
  secretEnvVar: string;
  prefix?: string;
}

/**
 * Preserves HMAC-SHA256 signature verification on /whatsapp and /ondc webhooks.
 * Verification is enforced on POST requests whenever the webhook secret is configured.
 */
export function createWebhookHmacMiddleware(options: WebhookHmacOptions): RequestHandler {
  const prefix = options.prefix ?? 'sha256=';

  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'POST') {
      return next();
    }

    const secret = options.secret ?? process.env[options.secretEnvVar];
    if (!secret) {
      return next();
    }

    const headerVal = req.headers[options.headerName.toLowerCase()];
    const signatureHeader = Array.isArray(headerVal) ? headerVal[0] : headerVal;
    if (!signatureHeader || !signatureHeader.startsWith(prefix)) {
      return res.status(401).json({
        success: false,
        error: `Missing or malformed webhook HMAC signature header (${options.headerName})`,
      });
    }

    const providedHex = signatureHeader.slice(prefix.length).trim();
    const rawPayload = req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}), 'utf-8');
    const computedHex = crypto.createHmac('sha256', secret).update(rawPayload).digest('hex');

    const providedBuf = Buffer.from(providedHex, 'utf-8');
    const computedBuf = Buffer.from(computedHex, 'utf-8');
    if (
      providedBuf.length !== computedBuf.length ||
      !crypto.timingSafeEqual(providedBuf, computedBuf)
    ) {
      return res.status(401).json({
        success: false,
        error: 'Invalid webhook HMAC signature',
      });
    }

    return next();
  };
}
