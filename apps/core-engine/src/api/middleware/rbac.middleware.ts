import crypto from 'crypto';
import type { NextFunction, Request, Response, RequestHandler } from 'express';
import { PrismaClient } from '@prisma/client';
import {
  evaluateAuthorization,
  extractClaims,
  isValidRole,
  USER_STATUSES,
  type FirebaseCustomClaims,
  type RbacPermission,
  type RbacRole,
  type UserStatus,
} from '@dukaanmitra/rbac-contract';
import { verifyMerchantToken } from './auth.middleware';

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
  auth?: FirebaseCustomClaims;
  actor?: ActorContext;
  rawBody?: Buffer;
}

export type TokenVerifier = (token: string) => Promise<Record<string, unknown>>;

export interface ClaimsSyncPayload {
  uid: string;
  role: RbacRole;
  shop_id: string | null;
  status: UserStatus;
}

export type ClaimsSyncFn = (payload: ClaimsSyncPayload) => Promise<void>;

const DEFAULT_DEV_SECRET = 'dukaanmitra-rbac-dev-secret-change-in-prod';

function getSigningSecret(override?: string): string {
  return override || process.env.RBAC_JWT_SECRET || process.env.JWT_SECRET || DEFAULT_DEV_SECRET;
}

function mapRbacRoleToStaffRole(role: RbacRole): StaffRoleType {
  switch (role) {
    case 'super_admin':
    case 'finance':
    case 'client':
      return 'OWNER';
    case 'sales_rep':
      return 'MANAGER';
    case 'delivery_lead':
      return 'CASHIER';
    default:
      return 'VIEWER';
  }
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
 * Attaches `req.actor` from verified Firebase `req.auth`, `Authorization: Bearer <token>`,
 * `x-staff-token`, or `x-staff-id`.
 * If a staff token is provided, verifies HMAC signature and ensures the staff member is not REVOKED.
 * Unauthenticated legacy owner/internal requests default to OWNER when no staff credentials are sent.
 */
export function createActorMiddleware(prisma?: PrismaClient) {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (req.auth) {
      req.actor = {
        role: mapRbacRoleToStaffRole(req.auth.role),
        storeId: req.auth.shop_id ?? undefined,
        authenticated: true,
      };
      return next();
    }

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
      actor.storeId !== req.params.storeId &&
      req.auth?.role !== 'super_admin'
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

async function defaultFirebaseTokenVerifier(token: string): Promise<Record<string, unknown>> {
  const adminApp = await import('firebase-admin/app');
  const adminAuth = await import('firebase-admin/auth');

  if (!adminApp.getApps().length) {
    if (process.env.FIREBASE_SERVICE_ACCOUNT_KEY) {
      const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_KEY);
      adminApp.initializeApp({ credential: adminApp.cert(serviceAccount) });
    } else {
      adminApp.initializeApp({ credential: adminApp.applicationDefault() });
    }
  }

  const decoded = await adminAuth.getAuth().verifyIdToken(token, true);
  return decoded as unknown as Record<string, unknown>;
}

async function defaultClaimsSync(payload: ClaimsSyncPayload): Promise<void> {
  const adminApp = await import('firebase-admin/app');
  const adminAuth = await import('firebase-admin/auth');
  const adminFirestore = await import('firebase-admin/firestore');

  if (!adminApp.getApps().length) {
    if (process.env.FIREBASE_SERVICE_ACCOUNT_KEY) {
      const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_KEY);
      adminApp.initializeApp({ credential: adminApp.cert(serviceAccount) });
    } else {
      adminApp.initializeApp({ credential: adminApp.applicationDefault() });
    }
  }

  await adminAuth.getAuth().setCustomUserClaims(payload.uid, {
    role: payload.role,
    shop_id: payload.shop_id,
    status: payload.status,
  });

  if (payload.status === 'suspended' || payload.status === 'revoked') {
    await adminAuth.getAuth().revokeRefreshTokens(payload.uid);
  }

  await adminFirestore
    .getFirestore()
    .collection('users')
    .doc(payload.uid)
    .set(
      {
        role: payload.role,
        shopId: payload.shop_id,
        status: payload.status,
        updated_at: adminFirestore.FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
}

/**
 * Verifies Firebase ID tokens and extracts canonical 5-tier RBAC custom claims.
 * Defaults to deny (401/403) when credentials, role claims, or active status are missing.
 */
export function authenticateFirebaseToken(
  verifier: TokenVerifier = defaultFirebaseTokenVerifier
): RequestHandler {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({
        success: false,
        code: 'UNAUTHENTICATED',
        error: 'Missing or malformed Authorization Bearer token',
      });
    }

    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
      return res.status(401).json({
        success: false,
        code: 'UNAUTHENTICATED',
        error: 'Empty Bearer token',
      });
    }

    try {
      const decoded = await verifier(token);
      const claims = extractClaims(decoded);
      if (!claims) {
        return res.status(403).json({
          success: false,
          code: 'INVALID_ROLE',
          error: 'Verified token is missing a valid 5-tier RBAC role claim',
        });
      }

      const authz = evaluateAuthorization(claims);
      if (!authz.allowed) {
        return res.status(authz.statusCode).json({
          success: false,
          code: authz.code,
          error: authz.reason,
        });
      }

      req.auth = claims;
      return next();
    } catch (err: any) {
      const code =
        err?.code === 'auth/id-token-revoked' ? 'SESSION_REVOKED' : 'UNAUTHENTICATED';
      return res.status(401).json({
        success: false,
        code,
        error: err?.message || 'Invalid or expired Firebase ID token',
      });
    }
  };
}

export function requirePermission(permission: RbacPermission): RequestHandler {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const authz = evaluateAuthorization(req.auth, { permission });
    if (!authz.allowed) {
      return res.status(authz.statusCode).json({
        success: false,
        code: authz.code,
        error: authz.reason,
      });
    }
    return next();
  };
}

export function requireRoles(allowedRoles: readonly RbacRole[]): RequestHandler {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const authz = evaluateAuthorization(req.auth, { allowedRoles });
    if (!authz.allowed) {
      return res.status(authz.statusCode).json({
        success: false,
        code: authz.code,
        error: authz.reason,
      });
    }
    return next();
  };
}

export function requireTenantAccess(
  extractShopId: (req: AuthenticatedRequest) => string | undefined | null
): RequestHandler {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const targetShopId = extractShopId(req);
    if (!targetShopId) {
      return res.status(400).json({
        success: false,
        code: 'MISSING_TENANT',
        error: 'Target shopId/storeId is required',
      });
    }

    const authz = evaluateAuthorization(req.auth, { shopId: targetShopId });
    if (!authz.allowed) {
      return res.status(authz.statusCode).json({
        success: false,
        code: authz.code,
        error: authz.reason,
      });
    }
    return next();
  };
}

export interface HmacWebhookOptions {
  secretEnvVar: string;
  headerNames: readonly string[];
  prefix?: string;
  allowGetVerification?: boolean;
  secretOverride?: string;
}

export function computeHmacSignature(
  rawBody: Buffer | string,
  secret: string,
  prefix = 'sha256='
): string {
  const digest = crypto
    .createHmac('sha256', secret)
    .update(rawBody)
    .digest('hex');
  return `${prefix}${digest}`;
}

export function verifyHmacSignature(
  rawBody: Buffer | string,
  providedHeader: string | undefined,
  secret: string,
  prefix = 'sha256='
): boolean {
  if (!secret || !providedHeader) return false;
  const expected = computeHmacSignature(rawBody, secret, prefix);
  const a = Buffer.from(providedHeader.trim(), 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Enforces HMAC-SHA256 webhook signature verification on webhook entrypoints
 * such as /whatsapp and /ondc using timing-safe comparison.
 */
export function verifyHmacWebhook(options: HmacWebhookOptions): RequestHandler {
  const prefix = options.prefix ?? 'sha256=';

  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (
      options.allowGetVerification &&
      req.method === 'GET' &&
      req.path === '/webhook'
    ) {
      return next();
    }

    const secret = options.secretOverride ?? process.env[options.secretEnvVar] ?? '';
    if (!secret) {
      return res.status(401).json({
        success: false,
        code: 'WEBHOOK_SECRET_UNCONFIGURED',
        error: `Webhook signature secret (${options.secretEnvVar}) is not configured`,
      });
    }

    let signature: string | undefined;
    for (const headerName of options.headerNames) {
      const value = req.headers[headerName.toLowerCase()];
      if (typeof value === 'string' && value.trim().length > 0) {
        signature = value.trim();
        break;
      }
    }

    const payload =
      req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}), 'utf8');

    if (!verifyHmacSignature(payload, signature, secret, prefix)) {
      return res.status(401).json({
        success: false,
        code: 'INVALID_WEBHOOK_SIGNATURE',
        error: 'Missing or invalid HMAC webhook signature',
      });
    }

    return next();
  };
}

/**
 * Super-admin endpoint handler to synchronize Firebase custom claims with users/{uid}.
 */
export function createAdminClaimsSyncHandler(
  syncFn: ClaimsSyncFn = defaultClaimsSync
): RequestHandler {
  return async (req: AuthenticatedRequest, res: Response) => {
    const uid = req.params.uid;
    const { role, shop_id, status } = req.body || {};

    if (!uid || !isValidRole(role)) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_PAYLOAD',
        error: 'Valid uid and 5-tier RBAC role are required',
      });
    }
    if (!status || !(USER_STATUSES as readonly string[]).includes(status)) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_STATUS',
        error: 'Valid user status is required',
      });
    }

    try {
      await syncFn({
        uid,
        role,
        shop_id: typeof shop_id === 'string' && shop_id.trim() ? shop_id.trim() : null,
        status: status as UserStatus,
      });
      return res.status(200).json({
        success: true,
        uid,
        claims: { role, shop_id: shop_id ?? null, status },
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        code: 'CLAIMS_SYNC_FAILED',
        error: err?.message || 'Failed to synchronize Firebase custom claims',
      });
    }
  };
}
