import { NextRequest, NextResponse } from 'next/server';
import { approveProposal } from '@/lib/services/action-engine';
import {
  APPROVER_ROLES,
  AuthGuardError,
  enforceRole,
  enforceTenantAccess,
  requireVerifiedActor,
} from '@/lib/server-auth';

type ExecuteActionBody = {
  proposalId?: string;
  shopId?: string;
  action?: {
    type?: string;
    payload?: {
      shopId?: string;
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

export async function POST(request: NextRequest) {
  try {
    // 1. Authenticate caller via verified Firebase ID token and Firestore user profile.
    // Any body-supplied `actor` is intentionally ignored.
    const actor = await requireVerifiedActor(request, { route: '/api/execute-action' });

    const body = await request.json().catch(() => null);
    if (!isPlainObject(body)) {
      return NextResponse.json(
        { success: false, message: 'Payload must be a JSON object.' },
        { status: 400 }
      );
    }

    const parsed = body as ExecuteActionBody;
    const bodyShopId =
      sanitizeText(parsed.shopId) ??
      (isPlainObject(parsed.action) && isPlainObject(parsed.action.payload)
        ? sanitizeText(parsed.action.payload.shopId)
        : null);

    // 2. Enforce tenant isolation against any requested shopId before role/proposal checks.
    const targetShopId = bodyShopId ?? actor.shopId;
    if (targetShopId) {
      await enforceTenantAccess(actor, targetShopId, { route: '/api/execute-action' });
    }

    // 3. Enforce human approver role (owner or manager).
    await enforceRole(actor, APPROVER_ROLES, { route: '/api/execute-action' });

    if (!targetShopId) {
      return NextResponse.json(
        { success: false, message: 'Authenticated user is not bound to a shop.' },
        { status: 400 }
      );
    }

    // 4. Require a pending proposalId for approval execution.
    const proposalId = sanitizeText(parsed.proposalId);
    if (!proposalId) {
      return NextResponse.json(
        { success: false, message: 'A pending proposalId is required to execute this action.' },
        { status: 400 }
      );
    }

    const result = await approveProposal(proposalId, actor, targetShopId);
    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    if (error instanceof AuthGuardError) {
      return NextResponse.json(
        { success: false, message: error.message },
        { status: error.status }
      );
    }
    console.error('[API_ERROR] /api/execute-action', error);
    return NextResponse.json(
      { success: false, message: 'Failed to execute action.' },
      { status: 500 }
    );
  }
}
