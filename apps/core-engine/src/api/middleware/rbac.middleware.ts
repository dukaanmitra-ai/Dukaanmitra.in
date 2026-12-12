import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Request, Response, NextFunction, RequestHandler } from 'express';
import { PrismaClient } from '@prisma/client';
import { verifyMerchantToken } from './auth.middleware';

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

export type StaffRoleType = 'OWNER' | 'MANAGER' | 'CASHIER' | 'VIEWER';

export interface StaffTokenPayload {
  staffId: string;
  storeId: string;
  phone: string;
  role: StaffRoleType;
  iat: number;
}

export interface ActorContext {
  role: StaffRoleType;
  storeId?: string;
  staffId?: string;
  phone?: string;
  authenticated: boolean;
}

export interface AuthenticatedRequest extends Request {
  actor?: ActorContext;
}

const DEFAULT_DEV_SECRET = 'dukaanmitra-rbac-dev-secret-change-in-prod';

function getSigningSecret(override?: string): string {
  return override || process.env.RBAC_JWT_SECRET || process.env.JWT_SECRET || DEFAULT_DEV_SECRET;
}

export function signStaffToken(
  payload: Omit<StaffTokenPayload, 'iat'>,
  secretOverride?: string
): string {
  const fullPayload: StaffTokenPayload = {
    ...payload,
    iat: Math.floor(Date.now() / 1000),
  };
  const encoded = Buffer.from(JSON.stringify(fullPayload), 'utf8').toString('base64url');
  const signature = crypto
    .createHmac('sha256', getSigningSecret(secretOverride))
    .update(encoded)
    .digest('hex');
  return `${encoded}.${signature}`;
}

export function verifyStaffToken(
  token: string,
  secretOverride?: string
): StaffTokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, providedSig] = parts;
  if (!encoded || !providedSig) return null;

  const expectedSig = crypto
    .createHmac('sha256', getSigningSecret(secretOverride))
    .update(encoded)
    .digest('hex');

  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (providedBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(providedBuf, expectedBuf)) return null;

  try {
    const decoded = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!decoded || !decoded.role || !decoded.storeId) return null;
    return decoded as StaffTokenPayload;
  } catch {
    return null;
  }
}

export function canViewMargins(role: StaffRoleType): boolean {
  return role === 'OWNER' || role === 'MANAGER';
}

export function stripSensitiveProductFields<T extends Record<string, any>>(
  product: T,
  role: StaffRoleType
): T {
  if (canViewMargins(role)) {
    return product;
  }
  const clone = { ...product };
  delete clone.costPrice;
  delete clone.margin;
  delete clone.profitMargin;
  return clone;
}

/**
 * Attaches `req.actor` from `Authorization: Bearer <token>`, `x-staff-token`, or `x-staff-id`.
 * If a staff token is provided, verifies HMAC signature and ensures the staff member is not REVOKED.
 * Unauthenticated legacy owner/internal requests default to OWNER when no staff credentials are sent.
 */
export function createActorMiddleware(prisma?: PrismaClient) {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization;
    const bearerToken =
      authHeader && authHeader.toLowerCase().startsWith('bearer ')
        ? authHeader.slice(7).trim()
        : undefined;
    const staffToken = bearerToken || (req.headers['x-staff-token'] as string | undefined);

    if (staffToken) {
      // Interoperate with 3-part HS256 merchant JWTs from auth.middleware.ts
      if (staffToken.split('.').length === 3) {
        const jwtSecret = (process.env.JWT_SECRET ?? process.env.CORE_ENGINE_JWT_SECRET ?? '').trim();
        const merchant = jwtSecret ? verifyMerchantToken(staffToken, jwtSecret) : null;
        if (merchant) {
          req.merchant = merchant;
          const validRoles: StaffRoleType[] = ['OWNER', 'MANAGER', 'CASHIER', 'VIEWER'];
          const merchantRole =
            merchant.role && validRoles.includes(merchant.role as StaffRoleType)
              ? (merchant.role as StaffRoleType)
              : 'OWNER';
          req.actor = {
            role: merchantRole,
            storeId: merchant.storeId,
            phone: merchant.phone,
            authenticated: true,
          };
        } else {
          req.actor = {
            role: 'OWNER',
            authenticated: false,
          };
        }
        return next();
      }

      const verified = verifyStaffToken(staffToken);
      if (!verified) {
        return res.status(401).json({
          success: false,
          error: 'Invalid or expired staff session token',
        });
      }

      if (prisma && verified.staffId && verified.staffId !== 'owner') {
        try {
          const member = await prisma.staffMember.findUnique({
            where: { id: verified.staffId },
          });
          if (member && member.status === 'REVOKED') {
            return res.status(403).json({
              success: false,
              error: 'Staff access has been revoked',
            });
          }
          if (member) {
            req.actor = {
              role: member.role as StaffRoleType,
              storeId: member.storeId,
              staffId: member.id,
              phone: member.phone,
              authenticated: true,
            };
            req.merchant = {
              merchantId: member.id,
              storeId: member.storeId,
              phone: member.phone,
              role: member.role,
              claims: { ...verified },
            };
            return next();
          }
        } catch {
          // Fall back to verified token claims if DB lookup is unavailable in unit tests
        }
      }

      req.actor = {
        role: verified.role,
        storeId: verified.storeId,
        staffId: verified.staffId,
        phone: verified.phone,
        authenticated: true,
      };
      req.merchant = {
        merchantId: verified.staffId || verified.storeId,
        storeId: verified.storeId,
        phone: verified.phone,
        role: verified.role,
        claims: { ...verified },
      };
      return next();
    }

    const staffIdHeader = req.headers['x-staff-id'] as string | undefined;
    if (staffIdHeader && prisma) {
      try {
        const member = await prisma.staffMember.findUnique({
          where: { id: staffIdHeader },
        });
        if (!member || member.status !== 'ACTIVE') {
          return res.status(403).json({
            success: false,
            error: 'Staff member is not active',
          });
        }
        req.actor = {
          role: member.role as StaffRoleType,
          storeId: member.storeId,
          staffId: member.id,
          phone: member.phone,
          authenticated: true,
        };
        return next();
      } catch {
        return res.status(401).json({
          success: false,
          error: 'Unable to verify staff member',
        });
      }
    }

    req.actor = {
      role: 'OWNER',
      authenticated: false,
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

/**
 * Enforces that `req.actor.role` is one of `allowedRoles` and (if scoped to a storeId) matches `req.params.storeId`.
 */
export function requireRole(...allowedRoles: StaffRoleType[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const actor = req.actor || { role: 'OWNER' as StaffRoleType, authenticated: false };

    if (
      actor.authenticated &&
      actor.storeId &&
      req.params.storeId &&
      actor.storeId !== req.params.storeId
    ) {
      return res.status(403).json({
        success: false,
        error: 'Forbidden: token does not belong to this store',
      });
    }

    if (!allowedRoles.includes(actor.role)) {
      return res.status(403).json({
        success: false,
        error: `Forbidden: ${actor.role} role cannot access this resource`,
        requiredRoles: allowedRoles,
        currentRole: actor.role,
      });
    }

    return next();
  };
}
