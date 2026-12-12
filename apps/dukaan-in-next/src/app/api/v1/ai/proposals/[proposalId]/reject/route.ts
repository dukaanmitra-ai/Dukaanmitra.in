import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import {
  buildSignedProxyHeaders,
  dispatchSignedN8nWebhook,
  getAiServicesBaseUrl,
  getLazyAdminDb,
  verifyProposalRequestAuth,
} from '@/lib/ai-proposals-auth';

export async function POST(
  request: NextRequest,
  context: { params: { proposalId: string } }
) {
  const proposalId = context.params?.proposalId;
  if (!proposalId) {
    return NextResponse.json({ error: 'Proposal ID is required.' }, { status: 400 });
  }

  const authResult = await verifyProposalRequestAuth(request, { requireDecisionRole: true });
  if (!authResult.ok) {
    return NextResponse.json({ error: authResult.message }, { status: authResult.status });
  }

  const body = await request.json().catch(() => ({}));
  const reason =
    body && typeof body.reason === 'string' && body.reason.trim()
      ? body.reason.trim().slice(0, 500)
      : 'Rejected by authorized reviewer';

  const ctx = authResult.context;
  const aiServicesUrl = getAiServicesBaseUrl();

  if (aiServicesUrl) {
    try {
      const upstreamRes = await fetch(
        `${aiServicesUrl}/api/v1/ai/proposals/${encodeURIComponent(proposalId)}/reject`,
        {
          method: 'POST',
          headers: buildSignedProxyHeaders(ctx),
          body: JSON.stringify({ reason }),
        }
      );
      const data = await upstreamRes.json().catch(() => ({ error: 'Invalid upstream response' }));
      return NextResponse.json(data, { status: upstreamRes.status });
    } catch (err) {
      console.error('[API_ERROR] POST /api/v1/ai/proposals/[id]/reject proxy failed', err);
      return NextResponse.json({ error: 'Failed to reach AI proposals service.' }, { status: 502 });
    }
  }

  try {
    const db = getLazyAdminDb();
    const docRef = db.collection('ai_proposals').doc(proposalId);
    const nowIso = new Date().toISOString();

    const txResult = await db.runTransaction(async (tx) => {
      const snap = await tx.get(docRef);
      if (!snap.exists) {
        return { error: 'Proposal not found.', status: 404 as const };
      }
      const data = snap.data() || {};
      if (ctx.role !== 'super_admin' && data.business_id !== ctx.shopId) {
        return { error: 'Access denied: Proposal belongs to another shop.', status: 403 as const };
      }
      if (data.status !== 'pending_approval') {
        return { error: `Conflict: Proposal is already ${data.status}.`, status: 409 as const };
      }

      tx.update(docRef, {
        status: 'rejected',
        resolved_at: nowIso,
        resolved_by: ctx.userId,
        rejection_reason: reason,
      });
      tx.set(db.collection('audit_logs').doc(`aud_${crypto.randomUUID()}`), {
        business_id: data.business_id,
        actor_id: ctx.userId,
        action: 'proposal.rejected',
        entity_type: 'proposal',
        entity_id: proposalId,
        reason,
        created_at: nowIso,
      });
      return { ok: true as const, proposal: data };
    });

    if ('error' in txResult) {
      return NextResponse.json({ error: txResult.error }, { status: txResult.status });
    }

    const outboxId = `evt_${crypto.randomUUID()}`;
    const dispatchRes = await dispatchSignedN8nWebhook(outboxId, 'proposal.rejected', {
      proposal_id: proposalId,
      business_id: txResult.proposal.business_id,
      action_type: txResult.proposal.action_type,
      payload: txResult.proposal.payload,
      resolved_by: ctx.userId,
      resolved_at: nowIso,
      reason,
    });
    await docRef.update({
      webhook_status: dispatchRes.status,
      webhook_last_error: dispatchRes.error ?? null,
    });

    return NextResponse.json(
      {
        success: true,
        proposal_id: proposalId,
        status: 'rejected',
        webhook_status: dispatchRes.status,
      },
      { status: 200 }
    );
  } catch (err) {
    console.error('[API_ERROR] POST /api/v1/ai/proposals/[id]/reject failed', err);
    return NextResponse.json({ error: 'Failed to reject proposal.' }, { status: 500 });
  }
}
