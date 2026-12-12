import { NextRequest, NextResponse } from 'next/server';
import { executeAction } from '@/lib/services/action-engine';
import { verifyFirebaseRequest, verifyShopMembership } from '@/lib/api-auth';

type ValidatedAction = {
  type: string;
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

function validateAndNormalizeAction(body: unknown): { valid: true; action: ValidatedAction } | { valid: false; message: string } {
  if (!isPlainObject(body)) {
    return { valid: false, message: 'Payload must be a JSON object.' };
  }

  const rawAction = body.action;
  if (!isPlainObject(rawAction)) {
    return { valid: false, message: 'Missing action object.' };
  }

  const actionType = sanitizeText(rawAction.type);
  const payload = rawAction.payload;

  if (!actionType || !isPlainObject(payload)) {
    return { valid: false, message: 'Invalid required fields in action.' };
  }

  const payloadShopId = sanitizeText(payload.shopId);
  const customerPhone = sanitizeText(payload.customerPhone);
  const transaction = isPlainObject(payload.transaction) ? payload.transaction : null;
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
    const authResult = await verifyFirebaseRequest(request);
    if (!authResult.ok) {
      return authResult.response;
    }

    const body = await request.json().catch(() => null);
    const validated = validateAndNormalizeAction(body);
    if (!validated.valid) {
      console.error('[VALIDATION_ERROR] /api/execute-action', validated.message);
      return NextResponse.json(
        { success: false, message: validated.message },
        { status: 400 }
      );
    }

    const membershipResult = await verifyShopMembership(
      authResult.user.uid,
      validated.action.payload.shopId
    );
    if (!membershipResult.ok) {
      return membershipResult.response;
    }

    // Derive actor strictly from verified Firebase token + Firestore shop membership.
    // Any client-supplied actor object in the request body is completely ignored.
    const verifiedActor = {
      id: authResult.user.uid,
      role: membershipResult.membership.role,
      shopId: membershipResult.membership.shopId,
    };

    const result = await executeAction(validated.action, verifiedActor);
    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    console.error('[API_ERROR] /api/execute-action', error);
    return NextResponse.json(
      { success: false, message: 'Failed to execute action.' },
      { status: 500 }
    );
  }
}
