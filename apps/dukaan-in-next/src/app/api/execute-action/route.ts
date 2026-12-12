import { NextRequest, NextResponse } from 'next/server';
import { executeAction } from '@/lib/services/action-engine';
import { verifyFirebaseActor } from '@/lib/auth/verify-request';

type ExecuteActionBody = {
  action?: {
    type?: string;
    proposalId?: string;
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
  proposalId?: string;
};

type NormalizedAction = {
  type: string;
  proposalId?: string;
  payload: {
    shopId: string;
    customerPhone: string;
    transaction: {
      customer_name?: string;
      amount: number;
      items?: string;
      type: 'credit' | 'payment';
    };
  };
};

const ALLOWED_HTTP_ACTOR_ROLES = new Set(['super_admin', 'owner', 'staff']);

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

function validateAndNormalizeBody(
  body: unknown
): { valid: true; action: NormalizedAction } | { valid: false; message: string } {
  if (!isPlainObject(body)) {
    return { valid: false, message: 'Payload must be a JSON object.' };
  }

  const parsed = body as ExecuteActionBody;
  if (!isPlainObject(parsed.action)) {
    return { valid: false, message: 'Missing action object.' };
  }

  const actionType = sanitizeText(parsed.action.type);
  const proposalId = sanitizeText(parsed.action.proposalId ?? parsed.proposalId);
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
    action: {
      type: actionType,
      proposalId: proposalId ?? undefined,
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
  };
}

export async function POST(request: NextRequest) {
  try {
    const authResult = await verifyFirebaseActor(request);
    if (!authResult.ok) {
      return NextResponse.json(
        { success: false, message: authResult.message },
        { status: authResult.status }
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

    // Derive actor strictly from verified Firebase token + Firestore user record
    const verifiedActor = authResult.actor;

    if (!ALLOWED_HTTP_ACTOR_ROLES.has(verifiedActor.role)) {
      return NextResponse.json(
        { success: false, message: 'Forbidden: role is not permitted over HTTP.' },
        { status: 403 }
      );
    }

    if (
      verifiedActor.role !== 'super_admin' &&
      verifiedActor.shopId !== validated.action.payload.shopId
    ) {
      return NextResponse.json(
        { success: false, message: 'Forbidden: tenant isolation violation.' },
        { status: 403 }
      );
    }

    const result = await executeAction(validated.action, verifiedActor);
    const status = result.statusCode ?? (result.success ? 200 : 400);
    return NextResponse.json(result, { status });
  } catch (error) {
    console.error('[API_ERROR] /api/execute-action', error);
    return NextResponse.json(
      { success: false, message: 'Failed to execute action.' },
      { status: 500 }
    );
  }
}
