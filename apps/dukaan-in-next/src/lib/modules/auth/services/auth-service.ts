
import { adminDb } from '@/lib/firebase-admin';
import { FieldValue } from 'firebase-admin/firestore';
import { UserProfile } from '@/docs/backend-types';
import { AuditService } from '../../audit/services/audit-service';
import { publishServerEvent } from '@/lib/services/server-event-publisher';
import crypto from 'crypto';

const VALID_CANONICAL_ROLES = new Set<UserProfile['role']>([
  'super_admin',
  'sales_rep',
  'delivery_lead',
  'finance',
  'client',
]);

export function isValidCanonicalRole(role: unknown): role is UserProfile['role'] {
  return typeof role === 'string' && VALID_CANONICAL_ROLES.has(role as UserProfile['role']);
}

/**
 * AuthService: Hardened User Management (5-tier RBAC).
 */
export class AuthService {
  static async updateRole(
    actor: { id: string; role: string },
    targetUid: string,
    newRole: UserProfile['role']
  ) {
    if (actor.role !== 'super_admin') {
      await AuditService.log({
        actorId: actor.id,
        actorRole: actor.role,
        action: 'rbac.denied',
        targetType: 'user',
        targetId: targetUid,
        after: {
          attemptedRole: newRole,
          reason: 'SuperAdmin role required for role updates',
          statusCode: 403,
        },
      });
      throw new Error('[AuthService] Permission Denied: SuperAdmin path required.');
    }

    if (!isValidCanonicalRole(newRole)) {
      await AuditService.log({
        actorId: actor.id,
        actorRole: actor.role,
        action: 'rbac.denied',
        targetType: 'user',
        targetId: targetUid,
        after: {
          attemptedRole: newRole,
          reason: `Invalid role '${String(newRole)}'. Must be one of: super_admin, sales_rep, delivery_lead, finance, client`,
          statusCode: 403,
        },
      });
      throw new Error(`[AuthService] Invalid role '${String(newRole)}': must be a canonical 5-tier RBAC role.`);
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
