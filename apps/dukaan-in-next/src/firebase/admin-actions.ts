
'use client';

import { getAuth } from 'firebase/auth';
import { doc, updateDoc, Firestore, serverTimestamp, collection, addDoc } from 'firebase/firestore';
import { type UserProfile, type Shop } from '@/docs/backend-types';
import { errorEmitter } from '@/firebase/error-emitter';
import { FirestorePermissionError } from '@/firebase/errors';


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
 * Updates a shop's status in Firestore.
 * This action is protected by security rules and should only succeed if the caller is a super_admin.
 */
export const updateShopStatus = async (firestore: Firestore, actor: { id: string, role: UserProfile['role'] }, shopId: string, status: Shop['status']) => {
    const shopRef = doc(firestore, 'shops', shopId);
    const data = { status };
    try {
        await updateDoc(shopRef, data);
        logAudit(firestore, {
            actorId: actor.id,
            actorRole: actor.role,
            action: 'shop:update:status',
            target: { type: 'shop', id: shopId },
            changes: { status },
            shopId: shopId,
        });
    } catch (serverError: any) {
        if (serverError.code === 'permission-denied') {
            const permissionError = new FirestorePermissionError({
                path: shopRef.path,
                operation: 'update',
                requestResourceData: data,
            });
            errorEmitter.emit('permission-error', permissionError);
        }
        throw serverError;
    }
}

/**
 * Updates details for a specific shop.
 * This action is protected by security rules and should only succeed if the caller is a super_admin.
 */
export const updateBusinessDetails = async (firestore: Firestore, actor: { id: string, role: UserProfile['role'] }, shopId: string, data: Partial<Shop>) => {
    const shopRef = doc(firestore, 'shops', shopId);
    const updateData = { ...data, updated_at: serverTimestamp() };
    try {
        await updateDoc(shopRef, updateData);
        logAudit(firestore, {
            actorId: actor.id,
            actorRole: actor.role,
            action: 'shop:update:details',
            target: { type: 'shop', id: shopId },
            changes: data,
            shopId: shopId,
        });
    } catch (serverError: any) {
        if (serverError.code === 'permission-denied') {
            const permissionError = new FirestorePermissionError({
                path: shopRef.path,
                operation: 'update',
                requestResourceData: updateData,
            });
            errorEmitter.emit('permission-error', permissionError);
        }
        throw serverError;
    }
}
