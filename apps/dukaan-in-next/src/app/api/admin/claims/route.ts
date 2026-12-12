import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { adminAuth, adminDb } from '@/lib/firebase-admin';
import { AuthService } from '@/lib/modules/auth/services/auth-service';
import {
  CANONICAL_ROLES,
  hasDukaanPermission,
  isCanonicalRole,
  isSessionRevoked,
} from '@/lib/security/rbac';

const provisionClaimsSchema = z.object({
  targetUid: z.string().trim().min(1),
  role: z.enum(CANONICAL_ROLES as [string, ...string[]]),
  tenantIds: z.array(z.string().trim().min(1)).optional(),
  territoryIds: z.array(z.string().trim().min(1)).optional(),
  shopId: z.string().trim().min(1).optional(),
  status: z.enum(['active', 'pending', 'suspended']).optional(),
});

function extractBearerToken(request: NextRequest): string | null {
  const authHeader = request.headers.get('authorization');
  if (!authHeader) return null;
  const match = authHeader.match(/^Bearer\s+(\S+)$/i);
  return match ? match[1] : null;
}

export async function POST(request: NextRequest) {
  try {
    const idToken = extractBearerToken(request);
    if (!idToken) {
      return NextResponse.json({ success: false, message: 'Unauthorized.' }, { status: 401 });
    }

    let decodedToken: Record<string, unknown> & { uid?: string; auth_time?: number; iat?: number };
    try {
      decodedToken = (await adminAuth.verifyIdToken(idToken, true)) as unknown as Record<string, unknown> & {
        uid?: string;
        auth_time?: number;
        iat?: number;
      };
    } catch {
      return NextResponse.json(
        { success: false, message: 'Invalid or expired authentication token.' },
        { status: 401 }
      );
    }

    if (!decodedToken?.uid) {
      return NextResponse.json({ success: false, message: 'Unauthorized.' }, { status: 401 });
    }

    const userDoc = await adminDb.collection('users').doc(decodedToken.uid).get();
    const profile = userDoc.exists ? userDoc.data() : undefined;

    const tokenTimestamp = decodedToken.auth_time ?? decodedToken.iat;
    if (
      isSessionRevoked(tokenTimestamp, decodedToken.sessionRevokedAt) ||
      isSessionRevoked(tokenTimestamp, profile?.sessionRevokedAt)
    ) {
      return NextResponse.json(
        { success: false, message: 'Session has been revoked.' },
        { status: 401 }
      );
    }

    const verifiedRole = isCanonicalRole(decodedToken.role)
      ? decodedToken.role
      : isCanonicalRole(profile?.role)
        ? profile.role
        : null;

    if (!profile || profile.status !== 'active' || !hasDukaanPermission('claims:provision', verifiedRole)) {
      return NextResponse.json({ success: false, message: 'Forbidden.' }, { status: 403 });
    }

    const body = await request.json().catch(() => null);
    const parsed = provisionClaimsSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, message: 'Invalid claims provisioning payload.', issues: parsed.error.issues },
        { status: 400 }
      );
    }

    const result = await AuthService.provisionUserClaims(
      { id: decodedToken.uid, role: verifiedRole! },
      parsed.data.targetUid,
      {
        role: parsed.data.role as (typeof CANONICAL_ROLES)[number],
        tenantIds: parsed.data.tenantIds,
        territoryIds: parsed.data.territoryIds,
        shopId: parsed.data.shopId,
        status: parsed.data.status,
      }
    );

    return NextResponse.json({ success: true, ...result }, { status: 200 });
  } catch (error) {
    console.error('[API_ERROR] /api/admin/claims', error);
    return NextResponse.json(
      { success: false, message: 'Failed to provision custom claims.' },
      { status: 500 }
    );
  }
}
