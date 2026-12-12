
'use client';

import { doc, updateDoc, Firestore, serverTimestamp, collection, addDoc } from 'firebase/firestore';
import { getAuth } from 'firebase/auth';
import { type UserProfile, type Shop } from '@/docs/backend-types';
import { errorEmitter } from '@/firebase/error-emitter';
import { FirestorePermissionError } from '@/firebase/errors';

async function patchAdminBusiness(
    shopId: string,
    payload: Record<string, unknown>
): Promise<void> {
    const auth = getAuth();
    const idToken = await auth.currentUser?.getIdToken();
    if (!idToken) {
        throw new Error('Authentication required to update business details.');
    }

    const response = await fetch(`/api/admin/businesses/${encodeURIComponent(shopId)}`, {
        method: 'PATCH',
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify(payload),
    });

    if (!response.ok) {
        let message = `Failed to update business (${response.status})`;
        try {
            const errBody = await response.json();
            if (errBody?.message) {
                message = errBody.message;
            }
        } catch {
            // Keep default message if response body is not JSON
        }
        throw new Error(message);
    }
}


const logAudit = (firestore: Firestore, details: {
    actorId: string;
    actorRole: UserProfile['role'];
    action: string;
    target: { type: string, id: string };
    shopId?: string;
    changes: object;
}) => {
    const logData = {
        id: doc(collection(firestore, 'auditLogs')).id,
        ...details,
        targetType: details.target.type,
        targetId: details.target.id,
        after: details.changes,
        createdAt: serverTimestamp(),
    };
    // Clean up the object to match the schema
    delete (logData as any).target;
    delete (logData as any).changes;


    addDoc(collection(firestore, 'auditLogs'), logData).catch(err => {
        console.error("CRITICAL: Failed to write audit log:", err);
    });
};


/**
 * Updates a user's role in Firestore.
 * This action is protected by security rules and should only succeed if the caller is a super_admin.
 * Throws an error on failure and emits a contextual permission error.
 */
export const updateUserRole = async (firestore: Firestore, actor: { id: string, role: UserProfile['role'] }, targetUid: string, role: UserProfile['role']) => {
  const userRef = doc(firestore, 'users', targetUid);
  const data = { role };
  try {
    await updateDoc(userRef, data);
    logAudit(firestore, {
        actorId: actor.id,
        actorRole: actor.role,
        action: 'user:update:role',
        target: { type: 'user', id: targetUid },
        changes: { role },
    });
  } catch (serverError: any) {
    if (serverError.code === 'permission-denied') {
      const permissionError = new FirestorePermissionError({
        path: userRef.path,
        operation: 'update',
        requestResourceData: data,
      });
      errorEmitter.emit('permission-error', permissionError);
    }
    throw serverError;
  }
};

/**
 * Updates a user's status in Firestore.
 * This action is protected by security rules and should only succeed if the caller is a super_admin.
 */
export const updateUserStatus = async (firestore: Firestore, actor: { id: string, role: UserProfile['role'] }, targetUid: string, status: UserProfile['status']) => {
  const userRef = doc(firestore, 'users', targetUid);
  const data = { status };
  try {
    await updateDoc(userRef, data);
    logAudit(firestore, {
        actorId: actor.id,
        actorRole: actor.role,
        action: 'user:update:status',
        target: { type: 'user', id: targetUid },
        changes: { status },
    });
  } catch (serverError: any) {
    if (serverError.code === 'permission-denied') {
      const permissionError = new FirestorePermissionError({
        path: userRef.path,
        operation: 'update',
        requestResourceData: data,
      });
      errorEmitter.emit('permission-error', permissionError);
    }
    throw serverError;
  }
};


/**
 * Updates a shop's status via the protected Admin API so metrics/global and audit logs stay in sync.
 */
export const updateShopStatus = async (
    _firestore: Firestore,
    _actor: { id: string, role: UserProfile['role'] },
    shopId: string,
    status: Shop['status']
) => {
    await patchAdminBusiness(shopId, { status, action: 'shop:update:status' });
}

/**
 * Updates details for a specific shop via the protected Admin API so metrics/global and audit logs stay in sync.
 */
export const updateBusinessDetails = async (
    _firestore: Firestore,
    _actor: { id: string, role: UserProfile['role'] },
    shopId: string,
    data: Partial<Shop>
) => {
    await patchAdminBusiness(shopId, { ...data, action: 'shop:update:details' });
}
