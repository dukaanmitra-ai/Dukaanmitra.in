
'use client';

import { getAuth } from 'firebase/auth';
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

async function callAdminUsersEndpoint(payload: {
  targetUid: string;
  role?: UserProfile['role'];
  status?: UserProfile['status'];
  shopId?: string | null;
}) {
  const currentUser = getAuth().currentUser;
  if (!currentUser) {
    throw new Error('Authentication required to perform admin user mutations.');
  }
  const idToken = await currentUser.getIdToken();
  const response = await fetch('/api/admin/users', {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify(payload),
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 403) {
      const permissionError = new FirestorePermissionError({
        path: `users/${payload.targetUid}`,
        operation: 'update',
        requestResourceData: payload,
      });
      errorEmitter.emit('permission-error', permissionError);
    }
    throw new Error(data.error || `Admin update failed with status ${response.status}`);
  }
  return data;
}


/**
 * Updates a user's canonical role via the server-verified admin endpoint.
 * Sets signed Firebase custom claims, updates Firestore, and writes an immutable audit log atomically.
 */
export const updateUserRole = async (
  _firestore: Firestore,
  _actor: { id: string, role: UserProfile['role'] },
  targetUid: string,
  role: UserProfile['role'],
  shopId?: string | null
) => {
  return callAdminUsersEndpoint({
    targetUid,
    role,
    ...(shopId !== undefined ? { shopId } : {}),
  });
};

/**
 * Updates a user's account status via the server-verified admin endpoint.
 * Refreshes signed Firebase custom claims, updates Firestore, and writes an immutable audit log atomically.
 */
export const updateUserStatus = async (
  _firestore: Firestore,
  _actor: { id: string, role: UserProfile['role'] },
  targetUid: string,
  status: UserProfile['status']
) => {
  return callAdminUsersEndpoint({ targetUid, status });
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
