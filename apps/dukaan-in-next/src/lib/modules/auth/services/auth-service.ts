
import { adminDb } from '@/lib/firebase-admin';
import { FieldValue } from 'firebase-admin/firestore';
import { UserProfile } from '@/docs/backend-types';
import { AuditService } from '../../audit/services/audit-service';
import { publishServerEvent } from '@/lib/services/server-event-publisher';
import crypto from 'crypto';

/**
 * AuthService: Hardened User Management.
 */
export class AuthService {
  static async updateRole(
    actor: { id: string; role: string },
    targetUid: string,
    newRole: UserProfile['role']
  ) {
    if (actor.role !== 'super_admin') {
      throw new Error('[AuthService] Permission Denied: SuperAdmin path required.');
    }

    const userRef = adminDb.collection('users').doc(targetUid);
    const userDoc = await userRef.get();
    
    if (!userDoc.exists) throw new Error('User not found');
    
    const before = userDoc.data();
    
    // Atomic update + record revocation timestamp
    await userRef.update({ 
      role: newRole, 
      sessionRevokedAt: FieldValue.serverTimestamp(),
      updated_at: FieldValue.serverTimestamp() 
    });

    await AuditService.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'auth:role:update',
      targetType: 'user',
      targetId: targetUid,
      before: { role: before?.role },
      after: { role: newRole }
    });

    await publishServerEvent({
      type: 'APPROVAL_REQUIRED',
      source: 'APP',
      idempotencyKey: `auth-role:${targetUid}:${newRole}:${crypto.randomUUID()}`,
      actor: {
        id: actor.id,
        role: actor.role,
      },
      payload: {
        workflowKey: 'auth-role-updated',
        reason: `Role change for user ${targetUid} from ${before?.role || 'unknown'} to ${newRole}`,
        riskLevel: newRole === 'super_admin' || newRole === 'finance' ? 'HIGH' : 'MEDIUM',
        requiredRole: 'super_admin',
        targetEntityId: targetUid,
        previousRole: before?.role,
        newRole,
      },
      metadata: {
        sourceModule: 'auth',
      },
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
