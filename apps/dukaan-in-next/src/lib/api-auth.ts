import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { auth } from 'firebase-admin';
import { adminDb } from '@/lib/firebase-admin';

export interface VerifiedFirebaseUser {
  uid: string;
  email?: string;
  role?: string;
}

export interface VerifiedShopMembership {
  shopId: string;
  uid: string;
  role: string;
  shopData: Record<string, any>;
}

export type AuthFailure = { ok: false; response: NextResponse };
export type FirebaseAuthResult = { ok: true; user: VerifiedFirebaseUser } | AuthFailure;
export type ShopMembershipResult = { ok: true; membership: VerifiedShopMembership } | AuthFailure;
export type CronAuthResult = { ok: true } | AuthFailure;

export interface ApiAuthDeps {
  verifyIdToken?: (token: string) => Promise<{ uid: string; email?: string; role?: string }>;
  getShopDoc?: (shopId: string) => Promise<{ exists: boolean; data: () => Record<string, any> | undefined }>;
  getMemberDoc?: (shopId: string, uid: string) => Promise<{ exists: boolean; data: () => Record<string, any> | undefined }>;
}

function extractBearerToken(request: Request): string | null {
  const header = request.headers.get('Authorization') || request.headers.get('authorization');
  if (!header) return null;
  const match = header.match(/^Bearer\s+(\S+)$/i);
  if (!match || !match[1]) return null;
  return match[1].trim();
}

export async function verifyFirebaseRequest(
  request: Request,
  deps?: ApiAuthDeps
): Promise<FirebaseAuthResult> {
  const idToken = extractBearerToken(request);
  if (!idToken) {
    return {
      ok: false,
      response: NextResponse.json({ message: 'Unauthorized' }, { status: 401 }),
    };
  }

  try {
    const verifyFn = deps?.verifyIdToken ?? ((token: string) => auth().verifyIdToken(token));
    const decoded = await verifyFn(idToken);
    if (!decoded?.uid) {
      return {
        ok: false,
        response: NextResponse.json({ message: 'Unauthorized' }, { status: 401 }),
      };
    }
    return {
      ok: true,
      user: {
        uid: decoded.uid,
        email: decoded.email,
        role: typeof decoded.role === 'string' ? decoded.role : undefined,
      },
    };
  } catch (error) {
    console.warn('[api-auth] Bearer token verification failed:', error instanceof Error ? error.message : 'unknown');
    return {
      ok: false,
      response: NextResponse.json({ message: 'Unauthorized' }, { status: 401 }),
    };
  }
}

export async function verifyShopMembership(
  uid: string,
  shopId: string,
  deps?: ApiAuthDeps
): Promise<ShopMembershipResult> {
  if (!shopId || typeof shopId !== 'string') {
    return {
      ok: false,
      response: NextResponse.json({ message: 'Forbidden' }, { status: 403 }),
    };
  }

  const shopDoc = deps?.getShopDoc
    ? await deps.getShopDoc(shopId)
    : await adminDb.collection('shops').doc(shopId).get();

  if (!shopDoc.exists) {
    return {
      ok: false,
      response: NextResponse.json({ message: 'Forbidden' }, { status: 403 }),
    };
  }

  const shopData = shopDoc.data() || {};
  if (shopData.owner_id === uid || shopData.ownerId === uid) {
    return {
      ok: true,
      membership: { shopId, uid, role: 'owner', shopData },
    };
  }

  // Check embedded members map (e.g. members: { [uid]: 'manager' | 'staff' | { role } })
  const embeddedMember = shopData.members?.[uid];
  if (embeddedMember) {
    const role = typeof embeddedMember === 'string'
      ? embeddedMember
      : typeof embeddedMember?.role === 'string'
        ? embeddedMember.role
        : 'staff';
    return {
      ok: true,
      membership: { shopId, uid, role, shopData },
    };
  }

  // Check subcollection shops/{shopId}/members/{uid}
  const memberDoc = deps?.getMemberDoc
    ? await deps.getMemberDoc(shopId, uid)
    : await adminDb.collection('shops').doc(shopId).collection('members').doc(uid).get();

  if (memberDoc.exists) {
    const memberData = memberDoc.data() || {};
    const role = typeof memberData.role === 'string' ? memberData.role : 'staff';
    return {
      ok: true,
      membership: { shopId, uid, role, shopData },
    };
  }

  return {
    ok: false,
    response: NextResponse.json({ message: 'Forbidden' }, { status: 403 }),
  };
}

export function verifyCronSecret(request: Request, envSecret: string | undefined = process.env.CRON_SECRET): CronAuthResult {
  if (!envSecret || !envSecret.trim()) {
    return {
      ok: false,
      response: NextResponse.json({ success: false, error: 'CRON_SECRET is not configured' }, { status: 500 }),
    };
  }

  const providedToken = extractBearerToken(request);
  if (!providedToken) {
    return {
      ok: false,
      response: NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 }),
    };
  }

  const expectedBuf = Buffer.from(envSecret, 'utf8');
  const providedBuf = Buffer.from(providedToken, 'utf8');
  if (expectedBuf.length !== providedBuf.length || !crypto.timingSafeEqual(expectedBuf, providedBuf)) {
    return {
      ok: false,
      response: NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 }),
    };
  }

  return { ok: true };
}
