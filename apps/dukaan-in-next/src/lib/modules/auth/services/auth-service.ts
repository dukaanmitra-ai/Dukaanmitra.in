
import { adminAuth, adminDb } from '@/lib/firebase-admin';
import { FieldValue } from 'firebase-admin/firestore';
import { isValidRole, type RbacRole, type UserStatus } from '@dukaanmitra/rbac-contract';
import { UserProfile } from '@/docs/backend-types';
import { AuditService } from '../../audit/services/audit-service';
import { eventBus } from '@/lib/services/domain-event-bus';

/**
 * AuthService: Hardened User Management with synchronized Firebase Custom Claims.
 */
export class AuthService {
  static async syncCustomClaims(uid: string, role: RbacRole, status: UserStatus, shopId?: string | null) {
    await adminAuth.setCustomUserClaims(uid, {
      role,
      status,
      shop_id: shopId ?? null,
    });
    if (status === 'suspended' || status === 'revoked') {
      await adminAuth.revokeRefreshTokens(uid);
    }
  }

  static async updateRole(
    actor: { id: string; role: string },
    targetUid: string,
    newRole: UserProfile['role']
  ) {
    if (actor.role !== 'super_admin') {
      throw new Error('[AuthService] Permission Denied: SuperAdmin path required.');
    }
    if (!isValidRole(newRole)) {
      throw new Error(`[AuthService] Invalid 5-tier RBAC role: ${String(newRole)}`);
    }

    const userRef = adminDb.collection('users').doc(targetUid);
    const userDoc = await userRef.get();
    
    if (!userDoc.exists) throw new Error('User not found');
    
    const before = userDoc.data();
    
    // Atomic update + record revocation timestamp + synchronize Firebase custom claims
    await userRef.update({ 
      role: newRole, 
      sessionRevokedAt: FieldValue.serverTimestamp(),
      updated_at: FieldValue.serverTimestamp() 
    });
    await this.syncCustomClaims(
      targetUid,
      newRole,
      (before?.status as UserStatus) || 'active',
      before?.shopId ?? null
    );

    await AuditService.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'auth:role:update',
      targetType: 'user',
      targetId: targetUid,
      before: { role: before?.role },
      after: { role: newRole }
    });

    eventBus.emit('auth.role.updated', { targetUid, newRole });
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
      sessionRevokedAt: status === 'suspended' || status === 'revoked' ? FieldValue.serverTimestamp() : null,
      updated_at: FieldValue.serverTimestamp() 
    });
    if (isValidRole(before?.role)) {
      await this.syncCustomClaims(targetUid, before.role, status, before?.shopId ?? null);
    }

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
