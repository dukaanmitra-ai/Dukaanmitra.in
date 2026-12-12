import { NextRequest, NextResponse } from 'next/server';
import { adminAuth, adminDb } from '@/lib/firebase-admin';
import { executeAction } from '@/lib/services/action-engine';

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
  proposalId?: string;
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

type AllowedHttpActorRole = 'super_admin' | 'finance' | 'owner' | 'staff';

const ALLOWED_HTTP_ACTOR_ROLES = new Set<AllowedHttpActorRole>([
  'super_admin',
  'finance',
  'owner',
  'staff',
]);

const MAX_STRING_LENGTH = 500;
const ALLOWED_ACTION_TYPES = new Set(['ADD_LEDGER_ENTRY', 'SEND_REMINDER']);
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

function isAllowedHttpActorRole(role: unknown): role is AllowedHttpActorRole {
  return typeof role === 'string' && ALLOWED_HTTP_ACTOR_ROLES.has(role as AllowedHttpActorRole);
}

function validateAndNormalizeBody(
  body: unknown
): { valid: true; data: { proposalId?: string; action: NormalizedExecuteAction } } | { valid: false; message: string } {
  if (!isPlainObject(body)) {
    return { valid: false, message: 'Payload must be a JSON object.' };
  }

  const parsed = body as ExecuteActionBody;
  if (!isPlainObject(parsed.action)) {
    return { valid: false, message: 'Missing action object.' };
  }

  const actionType = sanitizeText(parsed.action.type);
  const payload = parsed.action.payload;

  if (!actionType || !ALLOWED_ACTION_TYPES.has(actionType) || !isPlainObject(payload)) {
    return { valid: false, message: 'Invalid or unsupported action type.' };
  }

  const payloadShopId = sanitizeText(payload.shopId);
  const customerPhone = sanitizeText(payload.customerPhone);
  const transaction = payload.transaction;
  const transactionType = sanitizeText(transaction?.type);
  const customerName = sanitizeText(transaction?.customer_name);
  const items = sanitizeText(transaction?.items);
  const amount = transaction?.amount;
  const proposalId = parsed.proposalId !== undefined ? sanitizeText(parsed.proposalId) : null;

  if (parsed.proposalId !== undefined && !proposalId) {
    return { valid: false, message: 'Invalid proposalId.' };
  }

  if (
    !payloadShopId ||
    !customerPhone ||
    !transactionType ||
    (transactionType !== 'credit' && transactionType !== 'payment') ||
    typeof amount !== 'number' ||
    !Number.isFinite(amount) ||
    amount <= 0
  ) {
    return { valid: false, message: 'Invalid action payload fields.' };
  }

  return {
    valid: true,
    data: {
      proposalId: proposalId ?? undefined,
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
    // 1. Authenticate via Firebase ID token with revocation check (fail closed with 401)
    const idToken = extractBearerToken(request);
    if (!idToken) {
      return NextResponse.json(
        { success: false, message: 'Unauthorized.' },
        { status: 401 }
      );
    }

    let decodedToken: { uid: string };
    try {
      decodedToken = await adminAuth.verifyIdToken(idToken, true);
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

    // 2. Validate request body (ignoring any client-supplied actor field)
    const body = await request.json().catch(() => null);
    const validated = validateAndNormalizeBody(body);
    if (!validated.valid) {
      console.error('[VALIDATION_ERROR] /api/execute-action', validated.message);
      return NextResponse.json(
        { success: false, message: validated.message },
        { status: 400 },
      );
    }

    // 3. Load authoritative caller role and shop scope from Firestore users/{uid}
    const userDoc = await adminDb.collection('users').doc(decodedToken.uid).get();
    const profile = userDoc.exists ? userDoc.data() : undefined;

    if (!profile || profile.status !== 'active' || !isAllowedHttpActorRole(profile.role)) {
      return NextResponse.json(
        { success: false, message: 'Forbidden.' },
        { status: 403 }
      );
    }

    const targetShopId = validated.data.action.payload.shopId;
    const profileShopId =
      typeof profile.shopId === 'string' && profile.shopId.trim().length > 0
        ? profile.shopId.trim()
        : undefined;

    // 4. Enforce strict tenant isolation
    if (profile.role !== 'super_admin' && profileShopId !== targetShopId) {
      return NextResponse.json(
        { success: false, message: 'Forbidden: Cross-tenant action denied.' },
        { status: 403 }
      );
    }

    const verifiedActor = {
      id: decodedToken.uid,
      role: profile.role,
      shopId: profileShopId,
    };

    const result = await executeAction(
      validated.data.action,
      verifiedActor,
      undefined,
      validated.data.proposalId,
    );

    const status = result.statusCode ?? (result.success ? 200 : 400);
    return NextResponse.json(result, { status });
  } catch (error) {
    console.error('[API_ERROR] /api/execute-action', error);
    return NextResponse.json(
      { success: false, message: 'Failed to execute action.' },
      { status: 500 },
    );
  }
}
