
import { adminAuth, adminDb } from '@/lib/firebase-admin';
import { FieldValue } from 'firebase-admin/firestore';
import { CanonicalRole, FirebaseCustomClaims, UserProfile } from '@/docs/backend-types';
import { AuditService } from '../../audit/services/audit-service';
import { eventBus } from '@/lib/services/domain-event-bus';

const CANONICAL_ROLE_RANK: Record<CanonicalRole, number> = {
  super_admin: 100,
  finance: 80,
  delivery_lead: 60,
  sales_rep: 40,
  client: 20,
};

function isCanonicalRole(role: string): role is CanonicalRole {
  return Object.prototype.hasOwnProperty.call(CANONICAL_ROLE_RANK, role);
}

/**
 * AuthService: Hardened User Management & Signed Firebase Custom Claims Sync.
 */
export class AuthService {
  static async updateRole(
    actor: { id: string; role: string },
    targetUid: string,
    newRole: UserProfile['role'],
    shopId?: string
  ) {
    if (actor.role !== 'super_admin') {
      throw new Error('[AuthService] Permission Denied: SuperAdmin path required.');
    }

    if (!isCanonicalRole(newRole)) {
      throw new Error(`[AuthService] Invalid canonical role: '${newRole}'`);
    }

    const userRef = adminDb.collection('users').doc(targetUid);
    const userDoc = await userRef.get();

    if (!userDoc.exists) throw new Error('User not found');

    const before = userDoc.data();
    const previousRole = before?.role as string | undefined;
    const resolvedShopId = shopId !== undefined ? shopId : (before?.shopId as string | undefined);

    const claims: FirebaseCustomClaims = {
      role: newRole,
      ...(resolvedShopId ? { shopId: resolvedShopId } : {}),
    };

    // 1. Write signed Firebase Auth custom claims (canonical role + shopId scope)
    await adminAuth.setCustomUserClaims(targetUid, claims);

    // 2. Detect downgrade and revoke refresh tokens so stale claims cannot persist
    const isDowngrade =
      previousRole !== undefined &&
      isCanonicalRole(previousRole) &&
      CANONICAL_ROLE_RANK[newRole] < CANONICAL_ROLE_RANK[previousRole];

    const shouldRevoke = isDowngrade || previousRole !== newRole;
    if (shouldRevoke) {
      await adminAuth.revokeRefreshTokens(targetUid);
    }

    // 3. Mirror canonical role, shopId, and revocation timestamp in UserProfile
    await userRef.update({
      role: newRole,
      ...(resolvedShopId ? { shopId: resolvedShopId } : {}),
      claimsSyncedAt: FieldValue.serverTimestamp(),
      ...(shouldRevoke ? { sessionRevokedAt: FieldValue.serverTimestamp() } : {}),
      updated_at: FieldValue.serverTimestamp(),
    });

    // 4. Write immutable audit log entry
    await AuditService.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: isDowngrade ? 'auth:role:downgrade' : 'auth:role:update',
      targetType: 'user',
      targetId: targetUid,
      before: { role: previousRole, shopId: before?.shopId },
      after: {
        role: newRole,
        shopId: resolvedShopId,
        downgraded: isDowngrade,
        refreshTokensRevoked: shouldRevoke,
      },
    });

    eventBus.emit('auth.role.updated', {
      targetUid,
      newRole,
      shopId: resolvedShopId,
      downgraded: isDowngrade,
      refreshTokensRevoked: shouldRevoke,
    });
  }

  static async updateStatus(
    actor: { id: string; role: string },
    targetUid: string,
    status: UserProfile['status']
  ) {
    if (actor.role !== 'super_admin') throw new Error('Unauthorized');

    const userRef = adminDb.collection('users').doc(targetUid);
    const userDoc = await userRef.get();
    
    if (!userDoc.exists) throw new Error('User not found');
    
    const before = userDoc.data();
    await userRef.update({ 
      status, 
      sessionRevokedAt: status === 'suspended' ? FieldValue.serverTimestamp() : null,
      updated_at: FieldValue.serverTimestamp() 
    });

    await AuditService.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'auth:status:update',
      targetType: 'user',
      targetId: targetUid,
      before: { status: before?.status },
      after: { status }
    });
  }
}
