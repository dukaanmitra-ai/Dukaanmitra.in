import { NextRequest, NextResponse } from 'next/server';
import { adminAuth, adminDb } from '@/lib/firebase-admin';

export interface VerifiedSuperAdmin {
  uid: string;
  role: 'super_admin';
  email?: string;
  metadata: {
    ipAddress: string;
    userAgent: string;
  };
}

export type SuperAdminCheckResult =
  | { ok: true; actor: VerifiedSuperAdmin }
  | { ok: false; response: NextResponse };

export async function requireSuperAdmin(request: NextRequest): Promise<SuperAdminCheckResult> {
  const authHeader = request.headers.get('authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Unauthorized: Missing Bearer token.' },
        { status: 401 }
      ),
    };
  }

  const idToken = authHeader.slice('Bearer '.length).trim();
  if (!idToken) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Unauthorized: Empty Bearer token.' },
        { status: 401 }
      ),
    };
  }

  let decodedToken;
  try {
    decodedToken = await adminAuth.verifyIdToken(idToken);
  } catch (error) {
    console.warn('[requireSuperAdmin] Token verification failed:', error);
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Unauthorized: Invalid or expired token.' },
        { status: 401 }
      ),
    };
  }

  const actorDoc = await adminDb.collection('users').doc(decodedToken.uid).get();
  if (!actorDoc.exists) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Forbidden: SuperAdmin access required.' },
        { status: 403 }
      ),
    };
  }

  const actorData = actorDoc.data();
  if (actorData?.role !== 'super_admin' || actorData?.status === 'suspended') {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Forbidden: SuperAdmin access required.' },
        { status: 403 }
      ),
    };
  }

  const ipAddress =
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    request.headers.get('x-real-ip') ||
    'unknown';
  const userAgent = request.headers.get('user-agent') || 'unknown';

  return {
    ok: true,
    actor: {
      uid: decodedToken.uid,
      role: 'super_admin',
      email: decodedToken.email,
      metadata: { ipAddress, userAgent },
    },
  };
}
