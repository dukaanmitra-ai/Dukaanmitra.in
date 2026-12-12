import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import {
  buildSignedProxyHeaders,
  dispatchSignedN8nWebhook,
  getAiServicesBaseUrl,
  getLazyAdminDb,
  verifyProposalRequestAuth,
} from '@/lib/ai-proposals-auth';

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const requestedShopId = searchParams.get('shopId');
  const status = searchParams.get('status') || 'pending_approval';

  const authResult = await verifyProposalRequestAuth(request, { requestedShopId });
  if (!authResult.ok) {
    return NextResponse.json({ error: authResult.message }, { status: authResult.status });
  }

  const ctx = authResult.context;
  const aiServicesUrl = getAiServicesBaseUrl();

  if (aiServicesUrl) {
    try {
      const upstreamParams = new URLSearchParams();
      if (ctx.shopId && ctx.shopId !== 'all') {
        upstreamParams.set('shopId', ctx.shopId);
      }
      if (status) {
        upstreamParams.set('status', status);
      }
      const upstreamRes = await fetch(`${aiServicesUrl}/api/v1/ai/proposals?${upstreamParams.toString()}`, {
        method: 'GET',
        headers: buildSignedProxyHeaders(ctx),
        cache: 'no-store',
      });
      const data = await upstreamRes.json().catch(() => ({ error: 'Invalid upstream response' }));
      return NextResponse.json(data, { status: upstreamRes.status });
    } catch (err) {
      console.error('[API_ERROR] GET /api/v1/ai/proposals proxy failed', err);
      return NextResponse.json({ error: 'Failed to reach AI proposals service.' }, { status: 502 });
    }
  }

  try {
    const db = getLazyAdminDb();
    let q: FirebaseFirestore.Query = db.collection('ai_proposals');
    if (ctx.shopId && ctx.shopId !== 'all') {
      q = q.where('business_id', '==', ctx.shopId);
    }
    if (status && status !== 'all') {
      q = q.where('status', '==', status);
    }
    const snap = await q.limit(100).get();
    const proposals = snap.docs
      .map((doc) => ({ id: doc.id, ...doc.data() }))
      .sort((a: Record<string, any>, b: Record<string, any>) =>
        String(b.created_at || '').localeCompare(String(a.created_at || ''))
      );
    return NextResponse.json({ proposals }, { status: 200 });
  } catch (err) {
    console.error('[API_ERROR] GET /api/v1/ai/proposals firestore fallback failed', err);
    return NextResponse.json({ error: 'Failed to load proposals.' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object' || typeof body.action_type !== 'string' || !body.action_type.trim()) {
    return NextResponse.json({ error: 'Invalid proposal payload: action_type is required.' }, { status: 400 });
  }

  const requestedShopId = typeof body.shopId === 'string' ? body.shopId : null;
  const authResult = await verifyProposalRequestAuth(request, { requestedShopId });
  if (!authResult.ok) {
    return NextResponse.json({ error: authResult.message }, { status: authResult.status });
  }

  const ctx = authResult.context;
  const aiServicesUrl = getAiServicesBaseUrl();

  if (aiServicesUrl) {
    try {
      const upstreamRes = await fetch(`${aiServicesUrl}/api/v1/ai/proposals`, {
        method: 'POST',
        headers: buildSignedProxyHeaders(ctx),
        body: JSON.stringify({
          action_type: body.action_type,
          payload: body.payload && typeof body.payload === 'object' ? body.payload : {},
          shopId: ctx.shopId,
          expires_in_minutes: typeof body.expires_in_minutes === 'number' ? body.expires_in_minutes : 60,
        }),
      });
      const data = await upstreamRes.json().catch(() => ({ error: 'Invalid upstream response' }));
      return NextResponse.json(data, { status: upstreamRes.status });
    } catch (err) {
      console.error('[API_ERROR] POST /api/v1/ai/proposals proxy failed', err);
      return NextResponse.json({ error: 'Failed to reach AI proposals service.' }, { status: 502 });
    }
  }

  try {
    const db = getLazyAdminDb();
    const proposalId = `prop_${crypto.randomUUID()}`;
    const nowIso = new Date().toISOString();
    const expiresMin = typeof body.expires_in_minutes === 'number' ? Math.max(1, Math.min(body.expires_in_minutes, 1440)) : 60;
    const expiresAt = new Date(Date.now() + expiresMin * 60_000).toISOString();
    const proposalDoc = {
      id: proposalId,
      business_id: ctx.shopId,
      shop_name: ctx.shopId,
      actor_id: ctx.userId,
      action_type: body.action_type.trim(),
      payload: body.payload && typeof body.payload === 'object' ? body.payload : {},
      status: 'pending_approval',
      expires_at: expiresAt,
      created_at: nowIso,
      resolved_at: null,
      resolved_by: null,
      webhook_status: 'pending',
    };

    await db.collection('ai_proposals').doc(proposalId).set(proposalDoc);
    const outboxId = `evt_${crypto.randomUUID()}`;
    const dispatchRes = await dispatchSignedN8nWebhook(outboxId, 'proposal.created', proposalDoc);
    await db.collection('ai_proposals').doc(proposalId).update({
      webhook_status: dispatchRes.status,
      webhook_last_error: dispatchRes.error ?? null,
    });

    return NextResponse.json({ success: true, proposal: { ...proposalDoc, webhook_status: dispatchRes.status } }, { status: 201 });
  } catch (err) {
    console.error('[API_ERROR] POST /api/v1/ai/proposals firestore fallback failed', err);
    return NextResponse.json({ error: 'Failed to persist proposal.' }, { status: 500 });
  }
}
