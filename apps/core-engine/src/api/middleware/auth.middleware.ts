import { NextFunction, Request, Response } from 'express';
import {
  hasAnyRole,
  normalizeRole,
  type AccountStatus,
  type CanonicalRole,
} from '@dukaanmitra/rbac';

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
}

export type TokenVerifier = (token: string) => Promise<DecodedTokenPayload | null>;

export interface AuthenticatedRequest extends Request {
  auth?: VerifiedUserClaims;
}

async function defaultFirebaseTokenVerifier(
  token: string
): Promise<DecodedTokenPayload | null> {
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
        error: 'Unauthorized: invalid or expired Firebase ID token',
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
