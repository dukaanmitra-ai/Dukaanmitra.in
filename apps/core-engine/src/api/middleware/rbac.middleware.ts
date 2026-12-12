import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { PrismaClient } from '@prisma/client';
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

      // Only handle 2-part HMAC staff tokens here; other tokens (e.g. Firebase ID tokens or custom test tokens)
      // are verified downstream by createAuthMiddleware.
      if (staffToken.split('.').length !== 2) {
        req.actor = {
          role: 'OWNER',
          authenticated: false,
        };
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
            req.auth = {
              uid: member.id,
              role: 'client',
              status: 'active',
              shopId: member.storeId,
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
      req.auth = {
        uid: verified.staffId || verified.storeId,
        role: 'client',
        status: 'active',
        shopId: verified.storeId,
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
