import fs from 'fs';
import path from 'path';
import express, { Response } from 'express';
import request from 'supertest';
import { createAuthMiddleware, AuthRequestLike } from '../../../packages/shared-db/src/auth-middleware';

function buildTestApp(overrides: Partial<Parameters<typeof createAuthMiddleware>[0]> = {}) {
  const verifyIdToken = jest.fn().mockRejectedValue(new Error('Invalid token'));
  const getUserProfile = jest.fn().mockResolvedValue(null);
  const getOrCreateUser = jest.fn().mockImplementation(async (uid: string, email: string) => ({
    id: 1,
    uid,
    email,
  }));

  const { requireAuth, requireAdmin, optionalAuth } = createAuthMiddleware({
    verifyIdToken,
    getUserProfile,
    getOrCreateUser,
    ...overrides,
  });

  const app = express();
  app.get('/protected', requireAuth as any, (req, res: Response) => {
    const authReq = req as unknown as AuthRequestLike;
    res.json({ uid: authReq.dbUser?.uid, role: authReq.userRole, isAdmin: authReq.isAdmin });
  });
  app.get('/admin', requireAdmin as any, (req, res: Response) => {
    const authReq = req as unknown as AuthRequestLike;
    res.json({ uid: authReq.dbUser?.uid, role: authReq.userRole, isAdmin: authReq.isAdmin });
  });
  app.get('/optional', optionalAuth as any, (req, res: Response) => {
    const authReq = req as unknown as AuthRequestLike;
    res.json({ authenticated: Boolean(authReq.user), uid: authReq.dbUser?.uid ?? null });
  });

  return { app, verifyIdToken, getUserProfile, getOrCreateUser };
}

describe('hardened Firebase auth middleware', () => {
  it('contains zero jwt.decode, hardcoded JWT_SECRET, or hardcoded personal emails', () => {
    const authFile = path.resolve(__dirname, '../../dukaanmitra-in-app/src/middleware/auth.ts');
    const source = fs.readFileSync(authFile, 'utf8');
    expect(source).not.toContain('jwt.decode');
    expect(source).not.toContain('JWT_SECRET');
    expect(source.toLowerCase()).not.toContain('amitsharma99976@gmail.com');
    expect(source.toLowerCase()).not.toContain('amitsharmaanxt@gmail.com');
  });

  it('rejects missing bearer token with HTTP 401', async () => {
    const { app } = buildTestApp();
    const res = await request(app).get('/protected');
    expect(res.status).toBe(401);
  });

  it('rejects unsigned or malformed JWTs with HTTP 401 without falling back to jwt.decode', async () => {
    const unsignedJwt =
      Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url') +
      '.' +
      Buffer.from(JSON.stringify({ sub: 'attacker', email: 'admin@dukaanmitra.com' })).toString('base64url') +
      '.';

    const { app, verifyIdToken, getOrCreateUser } = buildTestApp();
    const res = await request(app)
      .get('/protected')
      .set('Authorization', `Bearer ${unsignedJwt}`);

    expect(res.status).toBe(401);
    expect(verifyIdToken).toHaveBeenCalledWith(unsignedJwt, true);
    expect(getOrCreateUser).not.toHaveBeenCalled();
  });

  it('rejects expired Firebase ID tokens with HTTP 401', async () => {
    const expiredErr: any = new Error('Token expired');
    expiredErr.code = 'auth/id-token-expired';
    const { app } = buildTestApp({
      verifyIdToken: jest.fn().mockRejectedValue(expiredErr),
    });

    const res = await request(app)
      .get('/protected')
      .set('Authorization', 'Bearer expired-token');

    expect(res.status).toBe(401);
    expect(res.body.error).toMatch(/expired/i);
  });

  it('rejects tokens issued before sessionRevokedAt with HTTP 401', async () => {
    const { app } = buildTestApp({
      verifyIdToken: jest.fn().mockResolvedValue({
        uid: 'user-1',
        email: 'merchant@shop.in',
        auth_time: 1_700_000_000,
      } as any),
      getUserProfile: jest.fn().mockResolvedValue({
        role: 'owner',
        status: 'active',
        sessionRevokedAt: new Date(1_700_000_500 * 1000),
      }),
    });

    const res = await request(app)
      .get('/protected')
      .set('Authorization', 'Bearer revoked-session-token');

    expect(res.status).toBe(401);
    expect(res.body.error).toMatch(/revoked/i);
  });

  it('allows active merchant token and blocks non-admin from /admin with HTTP 403', async () => {
    const { app } = buildTestApp({
      verifyIdToken: jest.fn().mockResolvedValue({
        uid: 'merchant-1',
        email: 'merchant@shop.in',
        auth_time: 1_700_001_000,
      } as any),
      getUserProfile: jest.fn().mockResolvedValue({
        role: 'owner',
        status: 'active',
        shopId: 'shop-1',
        sessionRevokedAt: new Date(1_700_000_000 * 1000),
      }),
    });

    const protectedRes = await request(app)
      .get('/protected')
      .set('Authorization', 'Bearer valid-merchant-token');
    expect(protectedRes.status).toBe(200);
    expect(protectedRes.body).toEqual({
      uid: 'merchant-1',
      role: 'owner',
      isAdmin: false,
    });

    const adminRes = await request(app)
      .get('/admin')
      .set('Authorization', 'Bearer valid-merchant-token');
    expect(adminRes.status).toBe(403);
  });

  it('allows active super_admin role on /admin', async () => {
    const { app } = buildTestApp({
      verifyIdToken: jest.fn().mockResolvedValue({
        uid: 'admin-1',
        email: 'ops@dukaanmitra.in',
        auth_time: 1_700_001_000,
      } as any),
      getUserProfile: jest.fn().mockResolvedValue({
        role: 'super_admin',
        status: 'active',
      }),
    });

    const adminRes = await request(app)
      .get('/admin')
      .set('Authorization', 'Bearer valid-admin-token');
    expect(adminRes.status).toBe(200);
    expect(adminRes.body.isAdmin).toBe(true);
  });

  it('optionalAuth ignores invalid tokens without impersonating any user', async () => {
    const { app, getOrCreateUser } = buildTestApp();
    const res = await request(app)
      .get('/optional')
      .set('Authorization', 'Bearer invalid.jwt.token');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ authenticated: false, uid: null });
    expect(getOrCreateUser).not.toHaveBeenCalled();
  });
});
