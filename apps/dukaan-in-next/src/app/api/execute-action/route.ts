import { NextRequest, NextResponse } from 'next/server';
import { getAuth } from 'firebase-admin/auth';
import { adminDb } from '@/lib/firebase-admin';
import { executeAction } from '@/lib/services/action-engine';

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

const MAX_STRING_LENGTH = 500;
const ALLOWED_ACTION_TYPES = new Set(['ADD_LEDGER_ENTRY', 'SEND_REMINDER']);
const VALID_ROLES = new Set(['owner', 'staff', 'franchise_admin', 'super_admin', 'finance']);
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

function validateAndNormalizeBody(
  body: unknown,
): { valid: true; data: ExecuteActionBody } | { valid: false; message: string } {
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
    // 1. Authenticate via Firebase ID token (fail closed with 401 if missing/invalid)
    const authHeader = request.headers.get('Authorization') ?? '';
    if (!authHeader.startsWith('Bearer ')) {
      return NextResponse.json(
        { success: false, message: 'Unauthorized: Missing Bearer token.' },
        { status: 401 },
      );
    }
    const idToken = authHeader.slice('Bearer '.length).trim();
    if (!idToken) {
      return NextResponse.json(
        { success: false, message: 'Unauthorized: Empty Bearer token.' },
        { status: 401 },
      );
    }

    let decodedToken;
    try {
      decodedToken = await getAuth().verifyIdToken(idToken);
    } catch {
      return NextResponse.json(
        { success: false, message: 'Unauthorized: Invalid or expired token.' },
        { status: 401 },
      );
    }

    // 2. Load authoritative caller role and shop scope from Firestore users/{uid}.
    //    Client-supplied body.actor is strictly ignored.
    const userDoc = await adminDb.collection('users').doc(decodedToken.uid).get();
    if (!userDoc.exists) {
      return NextResponse.json(
        { success: false, message: 'Forbidden: User profile not found.' },
        { status: 403 },
      );
    }

    const userData = userDoc.data() ?? {};
    const callerRole = typeof userData.role === 'string' ? userData.role.trim() : '';
    const callerStatus = typeof userData.status === 'string' ? userData.status.trim() : '';
    const callerShopId =
      typeof userData.shopId === 'string' && userData.shopId.trim().length > 0
        ? userData.shopId.trim()
        : undefined;

    if (!callerRole || !VALID_ROLES.has(callerRole)) {
      return NextResponse.json(
        { success: false, message: 'Forbidden: Account role is missing or invalid.' },
        { status: 403 },
      );
    }

    if (callerStatus && callerStatus !== 'active') {
      return NextResponse.json(
        { success: false, message: 'Forbidden: Account is not active.' },
        { status: 403 },
      );
    }

    // 3. Validate request body (ignoring any client-supplied actor field)
    const body = await request.json().catch(() => null);
    const validated = validateAndNormalizeBody(body);
    if (!validated.valid) {
      console.error('[VALIDATION_ERROR] /api/execute-action', validated.message);
      return NextResponse.json(
        { success: false, message: validated.message },
        { status: 400 },
      );
    }

    const targetShopId = validated.data.action!.payload!.shopId!;

    // 4. Enforce strict tenant isolation
    if (callerRole === 'franchise_admin') {
      return NextResponse.json(
        { success: false, message: 'Forbidden: Franchise admins cannot execute shop mutations.' },
        { status: 403 },
      );
    }

    if (callerRole !== 'super_admin' && callerShopId !== targetShopId) {
      return NextResponse.json(
        { success: false, message: 'Forbidden: Cross-tenant action denied.' },
        { status: 403 },
      );
    }

    const verifiedActor = {
      id: decodedToken.uid,
      role: callerRole,
      shopId: callerShopId,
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
