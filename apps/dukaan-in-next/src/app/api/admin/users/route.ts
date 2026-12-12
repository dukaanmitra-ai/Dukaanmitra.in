import { NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';
import { adminAuth, adminDb } from '@/lib/firebase-admin';

export const dynamic = 'force-dynamic';

const CANONICAL_ROLES = [
  'super_admin',
  'sales_rep',
  'delivery_lead',
  'finance',
  'client',
] as const;

const ACCOUNT_STATUSES = ['active', 'pending', 'suspended'] as const;

const MAX_CUSTOM_CLAIMS_BYTES = 1000;

const updateUserSchema = z
  .object({
    targetUid: z.string().min(1),
    role: z.enum(CANONICAL_ROLES).optional(),
    status: z.enum(ACCOUNT_STATUSES).optional(),
    shopId: z.string().min(1).nullable().optional(),
  })
  .refine(
    (data) =>
      data.role !== undefined ||
      data.status !== undefined ||
      data.shopId !== undefined,
    { message: 'At least one of role, status, or shopId must be provided.' }
  );

export async function PATCH(request: Request) {
  try {
    const authHeader = request.headers.get('Authorization');
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return NextResponse.json(
        { error: 'Unauthorized: missing bearer token.' },
        { status: 401 }
      );
    }

    const idToken = authHeader.slice('Bearer '.length).trim();
    if (!idToken) {
      return NextResponse.json(
        { error: 'Unauthorized: empty bearer token.' },
        { status: 401 }
      );
    }

    let decodedToken;
    try {
      decodedToken = await adminAuth.verifyIdToken(idToken);
    } catch {
      return NextResponse.json(
        { error: 'Unauthorized: invalid or expired ID token.' },
        { status: 401 }
      );
    }

    // Fail closed: require active super_admin custom claim
    if (decodedToken.role !== 'super_admin' || decodedToken.status !== 'active') {
      return NextResponse.json(
        { error: 'Forbidden: active super_admin claim required.' },
        { status: 403 }
      );
    }

    const body = await request.json();
    const parsed = updateUserSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid request payload.', details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const { targetUid, role, status, shopId } = parsed.data;

    if (targetUid === decodedToken.uid && (status === 'suspended' || (role && role !== 'super_admin'))) {
      return NextResponse.json(
        { error: 'Forbidden: super_admin cannot demote or suspend their own account.' },
        { status: 403 }
      );
    }

    const userRef = adminDb.collection('users').doc(targetUid);
    const userSnap = await userRef.get();
    if (!userSnap.exists) {
      return NextResponse.json({ error: 'Target user not found.' }, { status: 404 });
    }

    const existing = userSnap.data() || {};
    const nextRole = role ?? existing.role;
    const nextStatus = status ?? existing.status ?? 'active';
    const nextShopId =
      shopId === undefined ? existing.shopId : shopId === null ? undefined : shopId;

    if (!CANONICAL_ROLES.includes(nextRole)) {
      return NextResponse.json(
        { error: `Target user has invalid role '${String(nextRole)}'; specify a canonical role.` },
        { status: 400 }
      );
    }

    // Build compact custom claims (< 1,000 bytes)
    const customClaims: {
      role: (typeof CANONICAL_ROLES)[number];
      status: (typeof ACCOUNT_STATUSES)[number];
      shopId?: string;
    } = {
      role: nextRole,
      status: nextStatus,
    };
    if (typeof nextShopId === 'string' && nextShopId.trim().length > 0) {
      customClaims.shopId = nextShopId.trim();
    }

    const claimsBytes = Buffer.byteLength(JSON.stringify(customClaims), 'utf8');
    if (claimsBytes >= MAX_CUSTOM_CLAIMS_BYTES) {
      return NextResponse.json(
        { error: 'Custom claims payload exceeds 1,000 byte limit.' },
        { status: 400 }
      );
    }

    // 1. Update signed Firebase custom claims via firebase-admin
    await adminAuth.setCustomUserClaims(targetUid, customClaims);

    // 2. Atomically update Firestore user profile and write immutable audit log
    const changes: Record<string, unknown> = {};
    if (role !== undefined) changes.role = role;
    if (status !== undefined) changes.status = status;
    if (shopId !== undefined) {
      changes.shopId = shopId === null ? FieldValue.delete() : shopId;
    }

    const action =
      role !== undefined && status !== undefined
        ? 'user:update:role_and_status'
        : role !== undefined
        ? 'user:update:role'
        : status !== undefined
        ? 'user:update:status'
        : 'user:update:shop';

    const auditRef = adminDb.collection('auditLogs').doc();
    const batch = adminDb.batch();
    batch.update(userRef, {
      ...changes,
      claimsUpdatedAt: FieldValue.serverTimestamp(),
    });
    batch.set(auditRef, {
      id: auditRef.id,
      actorId: decodedToken.uid,
      actorRole: 'super_admin',
      action,
      targetType: 'user',
      targetId: targetUid,
      after: {
        role: customClaims.role,
        status: customClaims.status,
        ...(customClaims.shopId ? { shopId: customClaims.shopId } : {}),
      },
      createdAt: FieldValue.serverTimestamp(),
    });
    await batch.commit();

    return NextResponse.json(
      {
        success: true,
        uid: targetUid,
        claims: customClaims,
        auditLogId: auditRef.id,
      },
      { status: 200 }
    );
  } catch (error: any) {
    console.error('[/api/admin/users] Error:', error);
    return NextResponse.json(
      { error: 'Internal server error.' },
      { status: 500 }
    );
  }
}
