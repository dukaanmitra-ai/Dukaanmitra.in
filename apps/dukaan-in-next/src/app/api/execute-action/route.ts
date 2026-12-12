import { NextRequest, NextResponse } from 'next/server';
import { adminAuth, adminDb } from '@/lib/firebase-admin';
import { executeAction } from '@/lib/services/action-engine';
import {
  type CanonicalRole,
  hasDukaanPermission,
  hasShopAccess,
  isCanonicalRole,
  isSessionRevoked,
} from '@/lib/security/rbac';

type ExecuteActionPayload = {
  shopId: string;
  customerPhone: string;
  transaction: {
    customer_name?: string;
    amount: number;
    items?: string;
    type: 'credit' | 'payment';
  };
};

type NormalizedExecuteAction = {
  type: string;
  payload: ExecuteActionPayload;
};

type ExecuteActionBody = {
  action?: {
    type?: string;
    payload?: {
      shopId?: string;
      customerPhone?: string;
      transaction?: {
        customer_name?: string;
        amount?: number;
        items?: string;
        type?: 'credit' | 'payment';
      };
    };
  };
};

const MAX_STRING_LENGTH = 500;
const DANGEROUS_INPUT_PATTERN = /(<script|<\/script>|javascript:|onerror\s*=|onload\s*=|--|;\s*drop\s+table)/i;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function sanitizeText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().slice(0, MAX_STRING_LENGTH);
  if (!trimmed || DANGEROUS_INPUT_PATTERN.test(trimmed)) {
    return null;
  }
  return trimmed;
}

function extractBearerToken(request: NextRequest): string | null {
  const authHeader = request.headers.get('authorization');
  if (!authHeader) return null;
  const match = authHeader.match(/^Bearer\s+(\S+)$/i);
  return match ? match[1] : null;
}

function validateAndNormalizeBody(
  body: unknown
): { valid: true; data: { action: NormalizedExecuteAction } } | { valid: false; message: string } {
  if (!isPlainObject(body)) {
    return { valid: false, message: 'Payload must be a JSON object.' };
  }

  // Deliberately ignore any client-supplied `actor` object in the body.
  const parsed = body as ExecuteActionBody;
  if (!isPlainObject(parsed.action)) {
    return { valid: false, message: 'Missing action object.' };
  }

  const actionType = sanitizeText(parsed.action.type);
  const payload = parsed.action.payload;

  if (!actionType || !isPlainObject(payload)) {
    return { valid: false, message: 'Invalid required fields in action.' };
  }

  const payloadShopId = sanitizeText(payload.shopId);
  const customerPhone = sanitizeText(payload.customerPhone);
  const transaction = payload.transaction;
  const transactionType = sanitizeText(transaction?.type);
  const customerName = sanitizeText(transaction?.customer_name);
  const items = sanitizeText(transaction?.items);
  const amount = transaction?.amount;

  if (
    !payloadShopId ||
    !customerPhone ||
    !transactionType ||
    (transactionType !== 'credit' && transactionType !== 'payment') ||
    typeof amount !== 'number' ||
    !Number.isFinite(amount)
  ) {
    return { valid: false, message: 'Invalid action payload fields.' };
  }

  return {
    valid: true,
    data: {
      action: {
        type: actionType,
        payload: {
          shopId: payloadShopId,
          customerPhone,
          transaction: {
            customer_name: customerName ?? undefined,
            amount,
            items: items ?? undefined,
            type: transactionType as 'credit' | 'payment',
          },
        },
      },
    },
  };
}

export async function POST(request: NextRequest) {
  try {
    const idToken = extractBearerToken(request);
    if (!idToken) {
      return NextResponse.json(
        { success: false, message: 'Unauthorized.' },
        { status: 401 }
      );
    }

    let decodedToken: Record<string, unknown> & {
      uid?: string;
      auth_time?: number;
      iat?: number;
      role?: unknown;
      tenantIds?: unknown;
      sessionRevokedAt?: unknown;
    };
    try {
      decodedToken = (await adminAuth.verifyIdToken(idToken, true)) as unknown as Record<string, unknown> & {
        uid?: string;
        auth_time?: number;
        iat?: number;
        role?: unknown;
        tenantIds?: unknown;
        sessionRevokedAt?: unknown;
      };
    } catch (authError) {
      console.error('[AUTH_ERROR] /api/execute-action', authError);
      return NextResponse.json(
        { success: false, message: 'Invalid or expired authentication token.' },
        { status: 401 }
      );
    }

    if (!decodedToken?.uid) {
      return NextResponse.json(
        { success: false, message: 'Unauthorized.' },
        { status: 401 }
      );
    }

    const body = await request.json().catch(() => null);
    const validated = validateAndNormalizeBody(body);
    if (!validated.valid) {
      console.error('[VALIDATION_ERROR] /api/execute-action', validated.message);
      return NextResponse.json(
        { success: false, message: validated.message },
        { status: 400 }
      );
    }

    const userDoc = await adminDb.collection('users').doc(decodedToken.uid).get();
    const profile = userDoc.exists ? userDoc.data() : undefined;

    const tokenTimestamp = decodedToken.auth_time ?? decodedToken.iat;
    if (
      isSessionRevoked(tokenTimestamp, decodedToken.sessionRevokedAt) ||
      isSessionRevoked(tokenTimestamp, profile?.sessionRevokedAt)
    ) {
      return NextResponse.json(
        { success: false, message: 'Session has been revoked.' },
        { status: 401 }
      );
    }

    const verifiedRole: CanonicalRole | null = isCanonicalRole(decodedToken.role)
      ? decodedToken.role
      : isCanonicalRole(profile?.role)
        ? profile.role
        : null;

    const permissionKey = `action:${validated.data.action.type}`;
    if (
      !profile ||
      profile.status !== 'active' ||
      !verifiedRole ||
      !hasDukaanPermission(permissionKey, verifiedRole)
    ) {
      return NextResponse.json(
        { success: false, message: 'Forbidden.' },
        { status: 403 }
      );
    }

    const targetShopId = validated.data.action.payload.shopId;
    const profileShopId = typeof profile.shopId === 'string' ? profile.shopId : undefined;
    const claimTenantIds = Array.isArray(decodedToken.tenantIds) ? decodedToken.tenantIds : undefined;
    const profileTenantIds = Array.isArray(profile.tenantIds) ? profile.tenantIds : undefined;

    const isAuthorizedForShop = hasShopAccess(verifiedRole, targetShopId, {
      claimTenantIds,
      profileTenantIds,
      profileShopId,
    });

    if (!isAuthorizedForShop) {
      return NextResponse.json(
        { success: false, message: 'Forbidden.' },
        { status: 403 }
      );
    }

    const mergedTenantIds = Array.from(
      new Set(
        [
          ...(Array.isArray(claimTenantIds) ? claimTenantIds : []),
          ...(Array.isArray(profileTenantIds) ? profileTenantIds : []),
          ...(profileShopId ? [profileShopId] : []),
        ].filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
      )
    );

    const actor = {
      id: decodedToken.uid,
      role: verifiedRole,
      shopId: profileShopId,
      tenantIds: mergedTenantIds,
    };

    const result = await executeAction(validated.data.action, actor);
    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    console.error('[API_ERROR] /api/execute-action', error);
    return NextResponse.json(
      { success: false, message: 'Failed to execute action.' },
      { status: 500 }
    );
  }
}
