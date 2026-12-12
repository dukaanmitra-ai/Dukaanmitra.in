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
  insightId?: string;
  decision?: 'approve' | 'reject';
  decisionNotes?: string;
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
):
  | {
      valid: true;
      data: {
        action: NormalizedExecuteAction;
        proposalId?: string;
        insightId?: string;
        decision: 'approve' | 'reject';
        decisionNotes?: string;
      };
    }
  | { valid: false; message: string } {
  if (!isPlainObject(body)) {
    return { valid: false, message: 'Payload must be a JSON object.' };
  }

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

  const rawDecision = sanitizeText(parsed.decision);
  const decision: 'approve' | 'reject' = rawDecision === 'reject' ? 'reject' : 'approve';
  const proposalId = sanitizeText(parsed.proposalId) ?? undefined;
  const insightId = sanitizeText(parsed.insightId) ?? undefined;
  const decisionNotes = sanitizeText(parsed.decisionNotes) ?? undefined;

  return {
    valid: true,
    data: {
      proposalId,
      insightId,
      decision,
      decisionNotes,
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

    if (!profile || profile.status !== 'active' || !isAllowedHttpActorRole(profile.role)) {
      return NextResponse.json(
        { success: false, message: 'Forbidden.' },
        { status: 403 }
      );
    }

    const targetShopId = validated.data.action.payload.shopId;
    const profileShopId = typeof profile.shopId === 'string' ? profile.shopId : undefined;
    const isAuthorizedForShop =
      profile.role === 'super_admin' ||
      (profile.role === 'finance' && (!profileShopId || profileShopId === targetShopId)) ||
      ((profile.role === 'owner' || profile.role === 'staff') && profileShopId === targetShopId);

    if (!isAuthorizedForShop) {
      return NextResponse.json(
        { success: false, message: 'Forbidden.' },
        { status: 403 }
      );
    }

    const actor = {
      id: decodedToken.uid,
      role: profile.role,
      shopId: profileShopId,
    };

    const { proposalId, insightId, decision, decisionNotes } = validated.data;
    const resolvedAt = new Date().toISOString();
    const aiServicesUrl = (
      process.env.AI_SERVICES_URL ||
      process.env.NEXT_PUBLIC_AI_SERVICES_URL ||
      ''
    ).replace(/\/$/, '');
    const aiServiceToken = process.env.AI_SERVICES_TOKEN || '';

    if (decision === 'reject') {
      if (proposalId && aiServicesUrl && aiServiceToken) {
        await fetch(`${aiServicesUrl}/api/v1/ai/proposals/${encodeURIComponent(proposalId)}/reject`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${aiServiceToken}`,
          },
          body: JSON.stringify({ decision_notes: decisionNotes || 'Rejected by reviewer' }),
        }).catch(() => undefined);
      }

      if (insightId) {
        await adminDb
          .collection('shops')
          .doc(targetShopId)
          .collection('insights')
          .doc(insightId)
          .update({
            status: 'rejected',
            isRead: true,
            resolved_by: actor.id,
            resolved_at: resolvedAt,
            decision_notes: decisionNotes || 'Rejected by reviewer',
          });
      }

      return NextResponse.json(
        { success: true, status: 'rejected', resolved_by: actor.id, resolved_at: resolvedAt },
        { status: 200 }
      );
    }

    const result = await executeAction(validated.data.action, actor);

    if (result.success) {
      if (proposalId && aiServicesUrl && aiServiceToken) {
        await fetch(`${aiServicesUrl}/api/v1/ai/proposals/${encodeURIComponent(proposalId)}/approve`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${aiServiceToken}`,
          },
          body: JSON.stringify({ decision_notes: decisionNotes || 'Approved via Next.js dashboard' }),
        }).catch(() => undefined);
      }

      if (insightId) {
        await adminDb
          .collection('shops')
          .doc(targetShopId)
          .collection('insights')
          .doc(insightId)
          .update({
            status: 'approved',
            isRead: true,
            resolved_by: actor.id,
            resolved_at: resolvedAt,
            decision_notes: decisionNotes || null,
          });
      }
    }

    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    console.error('[API_ERROR] /api/execute-action', error);
    return NextResponse.json(
      { success: false, message: 'Failed to execute action.' },
      { status: 500 }
    );
  }
}
