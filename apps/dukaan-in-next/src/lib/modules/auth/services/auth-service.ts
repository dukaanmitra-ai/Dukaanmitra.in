import { adminAuth, adminDb } from '@/lib/firebase-admin';
import { FieldValue } from 'firebase-admin/firestore';
import type { UserProfile } from '@/docs/backend-types';
import { AuditService } from '../../audit/services/audit-service';
import { publishServerEvent } from '@/lib/services/server-event-publisher';
import {
  buildCustomClaimsPayload,
  type CanonicalRole,
  type CustomClaimsPayload,
  isCanonicalRole,
} from '@/lib/security/rbac';
import crypto from 'crypto';

export interface ProvisionClaimsInput {
  role: CanonicalRole;
  tenantIds?: string[];
  territoryIds?: string[];
  shopId?: string;
  status?: UserProfile['status'];
}

/**
 * AuthService: Hardened User Management & Firebase Custom Claims Provisioning.
 */
export class AuthService {
  static async provisionUserClaims(
    actor: { id: string; role: string },
    targetUid: string,
    input: ProvisionClaimsInput
  ): Promise<{ claims: CustomClaimsPayload; sessionRevokedAt: number }> {
    if (actor.role !== 'super_admin') {
      throw new Error('[AuthService] Permission Denied: SuperAdmin path required.');
    }

    if (!isCanonicalRole(input.role)) {
      throw new Error(`[AuthService] Invalid canonical RBAC role: ${String(input.role)}`);
    }

    const userRef = adminDb.collection('users').doc(targetUid);
    const userDoc = await userRef.get();
    const before = userDoc.exists ? userDoc.data() : undefined;

    const mergedTenantIds = Array.from(
      new Set(
        [
          ...(Array.isArray(input.tenantIds) ? input.tenantIds : []),
          ...(input.shopId ? [input.shopId] : []),
          ...(!input.tenantIds && !input.shopId && Array.isArray(before?.tenantIds)
            ? before.tenantIds
            : []),
          ...(!input.tenantIds && !input.shopId && typeof before?.shopId === 'string'
            ? [before.shopId]
            : []),
        ].filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
      )
    );

    const territoryIds = Array.isArray(input.territoryIds)
      ? input.territoryIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
      : Array.isArray(before?.territoryIds)
        ? before.territoryIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
        : [];

    const sessionRevokedAt = Math.floor(Date.now() / 1000);
    const claims = buildCustomClaimsPayload({
      role: input.role,
      tenantIds: mergedTenantIds,
      territoryIds,
      sessionRevokedAt,
    });

    await adminAuth.setCustomUserClaims(targetUid, claims);
    await adminAuth.revokeRefreshTokens(targetUid);

    const mirrorPayload: Record<string, unknown> = {
      uid: targetUid,
      role: input.role,
      tenantIds: mergedTenantIds,
      territoryIds,
      sessionRevokedAt,
      updated_at: FieldValue.serverTimestamp(),
    };

    if (input.shopId !== undefined) {
      mirrorPayload.shopId = input.shopId;
    } else if (mergedTenantIds.length === 1 && input.role === 'client') {
      mirrorPayload.shopId = mergedTenantIds[0];
    }

    if (input.status !== undefined) {
      mirrorPayload.status = input.status;
    } else if (!userDoc.exists) {
      mirrorPayload.status = 'active';
      mirrorPayload.createdAt = FieldValue.serverTimestamp();
    }

    if (userDoc.exists) {
      await userRef.update(mirrorPayload);
    } else {
      await userRef.set(mirrorPayload);
    }

    await AuditService.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'auth:claims:provision',
      targetType: 'user',
      targetId: targetUid,
      before: {
        role: before?.role,
        tenantIds: before?.tenantIds,
        territoryIds: before?.territoryIds,
      },
      after: {
        role: input.role,
        tenantIds: mergedTenantIds,
        territoryIds,
        sessionRevokedAt,
      },
    });

    await publishServerEvent({
      type: 'APPROVAL_REQUIRED',
      source: 'APP',
      idempotencyKey: `auth-role:${targetUid}:${input.role}:${crypto.randomUUID()}`,
      actor: {
        id: actor.id,
        role: actor.role,
      },
      payload: {
        workflowKey: 'auth-role-updated',
        reason: `Role/claims provisioned for user ${targetUid} from ${before?.role || 'unknown'} to ${input.role}`,
        riskLevel: input.role === 'super_admin' || input.role === 'finance' ? 'HIGH' : 'MEDIUM',
        requiredRole: 'super_admin',
        targetEntityId: targetUid,
        previousRole: before?.role,
        newRole: input.role,
      },
      metadata: {
        sourceModule: 'auth',
      },
    });

    return { claims, sessionRevokedAt };
  }

  static async updateRole(
    actor: { id: string; role: string },
    targetUid: string,
    newRole: UserProfile['role']
  ) {
    if (actor.role !== 'super_admin') {
      throw new Error('[AuthService] Permission Denied: SuperAdmin path required.');
    }

    const userDoc = await adminDb.collection('users').doc(targetUid).get();
    if (!userDoc.exists) throw new Error('User not found');

    await AuthService.provisionUserClaims(actor, targetUid, {
      role: newRole,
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
    const sessionRevokedAt = status === 'suspended' ? Math.floor(Date.now() / 1000) : null;

    await userRef.update({
      status,
      sessionRevokedAt,
      updated_at: FieldValue.serverTimestamp(),
    });

    if (status === 'suspended') {
      await adminAuth.revokeRefreshTokens(targetUid);
      if (isCanonicalRole(before?.role)) {
        const claims = buildCustomClaimsPayload({
          role: before.role,
          tenantIds: Array.isArray(before.tenantIds) ? before.tenantIds : undefined,
          territoryIds: Array.isArray(before.territoryIds) ? before.territoryIds : undefined,
          sessionRevokedAt: sessionRevokedAt ?? Math.floor(Date.now() / 1000),
        });
        await adminAuth.setCustomUserClaims(targetUid, claims);
      }
    }

    await AuditService.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'auth:status:update',
      targetType: 'user',
      targetId: targetUid,
      before: { status: before?.status },
      after: { status },
    });
  }
}
