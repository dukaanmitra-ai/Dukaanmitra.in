import { Request, Response, NextFunction } from 'express';
import { DecodedIdToken } from 'firebase-admin/auth';
import { adminAuth, adminDb } from '../lib/firebase-admin.ts';
import { getOrCreateUser } from '../db/users.ts';
import {
  createAuthMiddleware,
  UserProfileRecord,
} from '../../../../packages/shared-db/src/auth-middleware.ts';

export interface AuthRequest extends Request {
  user?: DecodedIdToken;
  dbUser?: { id: number; uid: string; email: string };
  userRole?: string;
  shopId?: string | null;
  isAdmin?: boolean;
}

async function defaultGetUserProfile(uid: string): Promise<UserProfileRecord | null> {
  const snap = await adminDb.collection('users').doc(uid).get();
  if (!snap.exists) return null;
  return snap.data() as UserProfileRecord;
}

const middleware = createAuthMiddleware({
  verifyIdToken: (token, checkRevoked = true) =>
    adminAuth.verifyIdToken(token, checkRevoked),
  getUserProfile: defaultGetUserProfile,
  getOrCreateUser,
});

export const requireAuth = (req: AuthRequest, res: Response, next: NextFunction) =>
  middleware.requireAuth(req as any, res as any, next);

export const requireAdmin = (req: AuthRequest, res: Response, next: NextFunction) =>
  middleware.requireAdmin(req as any, res as any, next);

export const optionalAuth = (req: AuthRequest, res: Response, next: NextFunction) =>
  middleware.optionalAuth(req as any, res as any, next);
