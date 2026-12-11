export type UserRole = 'super_admin' | 'franchise_admin' | 'owner' | 'staff' | 'viewer';

export interface DecodedFirebaseTokenLike {
  uid: string;
  email?: string;
  auth_time?: number;
  role?: string;
  [key: string]: unknown;
}

export interface UserProfileRecord {
  role?: UserRole | string;
  status?: string;
  shopId?: string | null;
  sessionRevokedAt?: Date | { toMillis(): number } | number | string | null;
}

export interface AuthRequestLike {
  headers: Record<string, string | string[] | undefined>;
  user?: DecodedFirebaseTokenLike;
  dbUser?: { id: number; uid: string; email: string };
  userRole?: string;
  shopId?: string | null;
  isAdmin?: boolean;
}

export interface AuthResponseLike {
  status(code: number): { json(body: unknown): unknown };
}

export type AuthNextFunction = () => void | Promise<void>;

export interface AuthMiddlewareDeps {
  verifyIdToken: (token: string, checkRevoked?: boolean) => Promise<DecodedFirebaseTokenLike>;
  getUserProfile: (uid: string) => Promise<UserProfileRecord | null>;
  getOrCreateUser: (uid: string, email: string) => Promise<{ id: number; uid: string; email: string }>;
}

const ADMIN_ROLES = new Set<string>(['super_admin', 'franchise_admin']);

function toEpochMillis(
  value: UserProfileRecord['sessionRevokedAt']
): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'object' && typeof value.toMillis === 'function') {
    return value.toMillis();
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

export function isSessionRevoked(
  decodedToken: DecodedFirebaseTokenLike,
  profile: UserProfileRecord | null
): boolean {
  if (!profile) return false;
  if (profile.status && profile.status !== 'active') {
    return true;
  }
  const revokedAtMs = toEpochMillis(profile.sessionRevokedAt);
  if (revokedAtMs === null) return false;
  const authTimeSec = decodedToken.auth_time;
  if (typeof authTimeSec !== 'number') {
    return true;
  }
  return authTimeSec * 1000 < revokedAtMs;
}

function extractBearerToken(req: AuthRequestLike): string | null {
  const rawHeader = req.headers.authorization;
  const authHeader = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return null;
  }
  const token = authHeader.slice('Bearer '.length).trim();
  return token.length > 0 ? token : null;
}

export function createAuthMiddleware(deps: AuthMiddlewareDeps) {
  const verifyAndHydrate = async (req: AuthRequestLike, token: string): Promise<void> => {
    // Strictly verify Firebase ID token with revocation checking enabled.
    // Never fall back to unverified jwt.decode or hardcoded secrets.
    const decodedToken = await deps.verifyIdToken(token, true);
    const profile = await deps.getUserProfile(decodedToken.uid);

    if (isSessionRevoked(decodedToken, profile)) {
      const err: any = new Error('Unauthorized: Session revoked or user inactive');
      err.code = 'auth/session-revoked';
      throw err;
    }

    const email = decodedToken.email || 'unknown@dukaanmitra.in';
    const dbUser = await deps.getOrCreateUser(decodedToken.uid, email);

    const role =
      (typeof profile?.role === 'string' && profile.role) ||
      (typeof decodedToken.role === 'string' && decodedToken.role) ||
      'owner';

    req.user = decodedToken;
    req.dbUser = dbUser;
    req.userRole = role;
    req.shopId = profile?.shopId ?? null;
    req.isAdmin = ADMIN_ROLES.has(role);
  };

  const requireAuth = async (
    req: AuthRequestLike,
    res: AuthResponseLike,
    next: AuthNextFunction
  ) => {
    const token = extractBearerToken(req);
    if (!token) {
      return res.status(401).json({ error: 'Unauthorized: Missing bearer token' });
    }

    try {
      await verifyAndHydrate(req, token);
      return next();
    } catch (error: any) {
      if (error?.code === 'auth/id-token-expired') {
        return res.status(401).json({ error: 'Unauthorized: Token expired' });
      }
      if (
        error?.code === 'auth/id-token-revoked' ||
        error?.code === 'auth/session-revoked'
      ) {
        return res.status(401).json({ error: 'Unauthorized: Session revoked' });
      }
      return res.status(401).json({ error: 'Unauthorized: Invalid token' });
    }
  };

  const requireAdmin = async (
    req: AuthRequestLike,
    res: AuthResponseLike,
    next: AuthNextFunction
  ) => {
    await requireAuth(req, res, () => {
      if (!req.isAdmin) {
        res.status(403).json({ error: 'Forbidden: Admin role required' });
        return;
      }
      next();
    });
  };

  const optionalAuth = async (
    req: AuthRequestLike,
    _res: AuthResponseLike,
    next: AuthNextFunction
  ) => {
    const token = extractBearerToken(req);
    if (!token) {
      return next();
    }

    try {
      await verifyAndHydrate(req, token);
    } catch {
      // Do not impersonate or fall back to unverified decoding on invalid tokens.
      req.user = undefined;
      req.dbUser = undefined;
      req.userRole = undefined;
      req.isAdmin = false;
    }
    return next();
  };

  return { requireAuth, requireAdmin, optionalAuth };
}
