import crypto from 'crypto';
import type { NextRequest } from 'next/server';
import { adminAuth, adminDb } from '@/lib/firebase-admin';

export interface VerifiedActor {
  id: string;
  role: string;
  shopId?: string;
}

export type AuthVerificationResult =
  | { ok: true; actor: VerifiedActor }
  | { ok: false; status: 401 | 403 | 500 | 503; message: string };

export type SecretVerificationResult =
  | { ok: true }
  | { ok: false; status: 401 | 503; message: string };

/**
 * Constant-time string comparison using crypto.timingSafeEqual.
 */
export function timingSafeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Extracts a Bearer token from the Authorization header.
 */
export function extractBearerToken(request: Request | NextRequest): string | null {
  const authHeader = request.headers.get('authorization');
  if (!authHeader) return null;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  const token = match[1].trim();
  return token.length > 0 ? token : null;
}

/**
 * Verifies a Bearer secret token against a configured environment secret.
 * Fails closed (503) if the secret is missing or empty.
 */
export function verifyBearerSecret(
  request: Request | NextRequest,
  expectedSecret: string | undefined,
  secretLabel: string
): SecretVerificationResult {
  if (!expectedSecret || expectedSecret.trim().length === 0) {
    return {
      ok: false,
      status: 503,
      message: `${secretLabel} is not configured.`,
    };
  }

  const provided = extractBearerToken(request);
  if (!provided || !timingSafeEqualStrings(provided, expectedSecret)) {
    return {
      ok: false,
      status: 401,
      message: 'Unauthorized',
    };
  }

  return { ok: true };
}

function toEpochMillis(value: unknown): number | null {
  if (value == null) return null;
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 1e12 ? value : value * 1000;
  }
  if (value instanceof Date) {
    return value.getTime();
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : parsed;
  }
  if (typeof value === 'object') {
    const obj = value as { toMillis?: () => number; seconds?: number; _seconds?: number };
    if (typeof obj.toMillis === 'function') {
      return obj.toMillis();
    }
    const seconds = typeof obj.seconds === 'number' ? obj.seconds : obj._seconds;
    if (typeof seconds === 'number' && Number.isFinite(seconds)) {
      return seconds * 1000;
    }
  }
  return null;
}

/**
 * Verifies a Firebase ID token, loads the user profile from Firestore,
 * checks account status and sessionRevokedAt, and returns a server-derived actor.
 */
export async function verifyFirebaseActor(
  request: Request | NextRequest
): Promise<AuthVerificationResult> {
  const idToken = extractBearerToken(request);
  if (!idToken) {
    return { ok: false, status: 401, message: 'Unauthorized' };
  }

  let decodedToken: { uid: string; iat?: number; auth_time?: number };
  try {
    decodedToken = await adminAuth.verifyIdToken(idToken, true);
  } catch {
    return { ok: false, status: 401, message: 'Unauthorized: invalid or expired token.' };
  }

  const userDoc = await adminDb.collection('users').doc(decodedToken.uid).get();
  if (!userDoc.exists) {
    return { ok: false, status: 403, message: 'Forbidden: user profile not found.' };
  }

  const userData = userDoc.data() as {
    role?: string;
    shopId?: string;
    status?: string;
    sessionRevokedAt?: unknown;
  };

  if (!userData?.role || userData.status === 'suspended') {
    return { ok: false, status: 403, message: 'Forbidden: account is suspended or lacks an assigned role.' };
  }

  const revokedAtMs = toEpochMillis(userData.sessionRevokedAt);
  if (revokedAtMs !== null) {
    const issuedAtSec = decodedToken.iat ?? decodedToken.auth_time ?? 0;
    const issuedAtMs = issuedAtSec * 1000;
    if (issuedAtMs < revokedAtMs) {
      return { ok: false, status: 401, message: 'Unauthorized: session has been revoked.' };
    }
  }

  return {
    ok: true,
    actor: {
      id: decodedToken.uid,
      role: userData.role,
      shopId: userData.shopId,
    },
  };
}
