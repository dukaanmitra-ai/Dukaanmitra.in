import assert from 'assert';
import express from 'express';
import http from 'http';
import { EventStore } from '../src/core/events/event-store';
import { EventRouter } from '../src/core/events/event-router';
import { AuditService } from '../src/core/services/audit.service';
import { N8nDispatcherService } from '../src/core/services/n8n-dispatcher.service';
import { PushService } from '../src/core/services/push.service';
import { ApprovalService } from '../src/core/services/approval.service';
import { createV1Routes } from '../src/api/routes/v1.routes';
import { createSignedActorToken } from '../src/core/auth/rbac';

interface CapturedWebhook {
  url: string;
  body: string;
  headers: Record<string, string>;
}

async function run() {
  console.log('🧪 Starting Canonical Approvals, 5-Tier RBAC, Idempotency & n8n Test Suite...\n');

  process.env.DB_MODE = 'memory';
  process.env.QUEUE_MODE = 'memory';
  process.env.NODE_ENV = 'test';

  const capturedWebhooks: CapturedWebhook[] = [];

  const eventStore = new EventStore(undefined);
  const eventRouter = new EventRouter(eventStore, 'memory');
  const auditService = new AuditService(undefined);
  const n8nDispatcher = new N8nDispatcherService(undefined, {
    secret: 'test-n8n-secret',
    baseUrl: 'http://n8n.local/webhook',
    sender: async (url, body, headers) => {
      capturedWebhooks.push({ url, body, headers });
      return { status: 200 };
    },
  });
  const pushService = new PushService(undefined);
  const approvalService = new ApprovalService(undefined, auditService, n8nDispatcher, pushService, eventRouter);

  const n8nQueue = eventRouter.getQueue('n8n_dispatcher');
  assert(n8nQueue, 'n8n_dispatcher queue must be registered');
  n8nQueue.process(async (job) => {
    await n8nDispatcher.process(job);
  });

  const app = express();
  app.use(express.json());
  app.use('/api/v1', createV1Routes({ approvalService, auditService, n8nDispatcher, pushService, eventRouter }));

  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as any;
  const baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;

  async function api(path: string, opts: RequestInit = {}) {
    const res = await fetch(`${baseUrl}${path}`, opts);
    const json = await res.json();
    return { status: res.status, json };
  }

  try {
    // 1. Register Android super_admin push token
    const regPush = await api('/devices/push-token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Actor-Id': 'founder_1',
        'X-Actor-Role': 'super_admin',
        'X-Store-Id': 'store_sharma_01',
      },
      body: JSON.stringify({
        token: 'android_fcm_founder_token_001',
        platform: 'android',
        storeId: 'store_sharma_01',
      }),
    });
    assert.strictEqual(regPush.status, 201, 'Push token registration must succeed');
    console.log('✓ 1. Android super_admin push token registered');

    // 2. Finance user (via ai-services) creates a high-risk Hinglish khata proposal
    const createRes = await api('/approvals', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Actor-Id': 'finance_user_1',
        'X-Actor-Role': 'finance',
        'X-Store-Id': 'store_sharma_01',
        'X-Client-Source': 'AI_SERVICES',
        'Idempotency-Key': 'khata-prop-key-001',
      },
      body: JSON.stringify({
        storeId: 'store_sharma_01',
        actionType: 'hinglish_khata_parsed',
        source: 'AI_SERVICES',
        payload: {
          customerName: 'Ramesh Kumar',
          customerPhone: '9876543210',
          entryType: 'debit',
          amount: 7500,
          notes: 'Ramesh ka 7500 udhaari likho',
        },
      }),
    });
    assert.strictEqual(createRes.status, 201, 'Proposal creation should return 201');
    const proposalId = createRes.json.proposal.id;
    assert(proposalId, 'Proposal ID must be returned');
    assert.strictEqual(createRes.json.proposal.status, 'PENDING_APPROVAL');
    assert.strictEqual(createRes.json.proposal.requiredRole, 'super_admin');

    // Verify push notification was dispatched with deep link
    const sentPush = pushService.getSentNotifications();
    assert.strictEqual(sentPush.length, 1, 'Expected 1 push notification to super_admin Android device');
    assert.strictEqual(sentPush[0].data.proposalId, proposalId);
    assert.strictEqual(sentPush[0].data.deepLink, `dukaanmitra://approvals/${proposalId}`);
    console.log('✓ 2. Hinglish khata proposal stored in canonical queue & Android push dispatched');

    // 3. Verify all 4 non-super_admin roles fail with HTTP 403 and log DENIED audit entries
    const blockedRoles = ['sales_rep', 'delivery_lead', 'finance', 'client'] as const;
    for (const role of blockedRoles) {
      const denyRes = await api(`/approvals/${proposalId}/approve`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Actor-Id': `user_${role}`,
          'X-Actor-Role': role,
          'X-Store-Id': 'store_sharma_01',
          'Idempotency-Key': `deny-attempt-${role}`,
        },
        body: JSON.stringify({ reason: 'Unauthorized attempt' }),
      });
      assert.strictEqual(denyRes.status, 403, `Role ${role} must receive HTTP 403 on super_admin proposal`);
    }

    const deniedLogs = await auditService.list({ entityId: proposalId, outcome: 'DENIED' });
    assert.strictEqual(deniedLogs.length, 4, 'All 4 blocked attempts must be recorded in immutable audit log');
    console.log('✓ 3. 5-tier RBAC blocked sales_rep/delivery_lead/finance/client with 403 + 4 DENIED audit logs');

    // 4. super_admin approves using signed Bearer token (one-step approval)
    const superAdminToken = createSignedActorToken({
      actorId: 'founder_1',
      role: 'super_admin',
      storeId: 'store_sharma_01',
      source: 'DESKTOP',
    });

    const approveRes = await api(`/approvals/${proposalId}/approve`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${superAdminToken}`,
        'Idempotency-Key': 'approve-idem-key-001',
      },
      body: JSON.stringify({ reason: 'Verified khata slip via Desktop .exe' }),
    });
    assert.strictEqual(approveRes.status, 200, 'super_admin approval must succeed');
    assert.strictEqual(approveRes.json.deduplicated, false);
    assert.strictEqual(approveRes.json.proposal.status, 'APPROVED');
    assert(approveRes.json.ledgerEntry?.id, 'Atomic ledger entry must be created');
    assert.strictEqual(approveRes.json.ledgerEntry.amount, 7500);
    assert.strictEqual(capturedWebhooks.length, 1, 'Exactly one n8n webhook must fire');
    assert(
      n8nDispatcher.verifySignature(capturedWebhooks[0].body, capturedWebhooks[0].headers['X-DukaanMitra-Signature']),
      'n8n webhook HMAC-SHA256 signature must verify'
    );
    console.log('✓ 4. super_admin approval posted ledger atomically and dispatched signed n8n webhook once');

    // 5. Replaying the same approval with the same Idempotency-Key returns original outcome with zero duplicates
    const replayRes = await api(`/approvals/${proposalId}/approve`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${superAdminToken}`,
        'Idempotency-Key': 'approve-idem-key-001',
      },
      body: JSON.stringify({ reason: 'Verified khata slip via Desktop .exe' }),
    });
    assert.strictEqual(replayRes.status, 200);
    assert.strictEqual(replayRes.json.deduplicated, true, 'Replay must return deduplicated: true');
    assert.strictEqual(replayRes.json.ledgerEntry.id, approveRes.json.ledgerEntry.id);
    assert.strictEqual(capturedWebhooks.length, 1, 'Replay must NOT trigger a second n8n webhook');

    const ledgerRes = await api('/ledger?storeId=store_sharma_01', {
      headers: { Authorization: `Bearer ${superAdminToken}` },
    });
    assert.strictEqual(ledgerRes.json.entries.length, 1, 'Replay must NOT create a second ledger entry');
    console.log('✓ 5. Idempotency replay returned original outcome with zero duplicate ledger/n8n writes');

    // 6. Cross-surface events: sales_rep onboarding handoff, delivery_lead status update, finance MRR report
    const onboardingEvent = await api('/events', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Actor-Id': 'sales_rep_1',
        'X-Actor-Role': 'sales_rep',
        'X-Client-Source': 'STUDIO_OS',
        'Idempotency-Key': 'evt-onboard-001',
      },
      body: JSON.stringify({
        type: 'MERCHANT_ONBOARDING_HANDOFF',
        payload: { storeId: 'store_new_99', merchantName: 'Gupta Kirana' },
      }),
    });
    assert.strictEqual(onboardingEvent.status, 202);

    const deliveryEvent = await api('/events', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Actor-Id': 'delivery_lead_1',
        'X-Actor-Role': 'delivery_lead',
        'X-Client-Source': 'ANDROID',
        'Idempotency-Key': 'evt-delivery-001',
      },
      body: JSON.stringify({
        type: 'DELIVERY_STATUS_UPDATED',
        payload: { storeId: 'store_new_99', orderId: 'ORD-55', status: 'DELIVERED' },
      }),
    });
    assert.strictEqual(deliveryEvent.status, 202);

    const mrrEvent = await api('/events', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Actor-Id': 'finance_user_1',
        'X-Actor-Role': 'finance',
        'X-Client-Source': 'STUDIO_OS',
        'Idempotency-Key': 'evt-mrr-001',
      },
      body: JSON.stringify({
        type: 'MRR_REPORT_REQUESTED',
        payload: { period: '2026-12', currency: 'INR' },
      }),
    });
    assert.strictEqual(mrrEvent.status, 202);

    // Replay delivery event with same idempotency key -> deduplicated
    const deliveryReplay = await api('/events', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Actor-Id': 'delivery_lead_1',
        'X-Actor-Role': 'delivery_lead',
        'Idempotency-Key': 'evt-delivery-001',
      },
      body: JSON.stringify({
        type: 'DELIVERY_STATUS_UPDATED',
        payload: { storeId: 'store_new_99', orderId: 'ORD-55', status: 'DELIVERED' },
      }),
    });
    assert.strictEqual(deliveryReplay.status, 200);
    assert.strictEqual(deliveryReplay.json.deduplicated, true);

    // Allow in-memory queue workers to flush
    await new Promise((r) => setTimeout(r, 80));

    const workflowTypesFired = new Set(capturedWebhooks.map((w) => w.headers['X-Workflow-Type']));
    assert(workflowTypesFired.has('hinglish_khata_parsed'), 'hinglish_khata_parsed n8n webhook must fire');
    assert(workflowTypesFired.has('merchant_onboarding_handoff'), 'merchant_onboarding_handoff n8n webhook must fire');
    assert(workflowTypesFired.has('delivery_status_updated'), 'delivery_status_updated n8n webhook must fire');
    assert(workflowTypesFired.has('mrr_reporting'), 'mrr_reporting n8n webhook must fire');
    assert.strictEqual(capturedWebhooks.length, 4, 'Expected exactly 4 unique signed n8n dispatches');
    console.log('✓ 6. All 4 signed n8n workflow triggers verified with idempotent event deduplication');

    // 7. Production durable queue guardrail check
    const prevNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    let threwInProdMemory = false;
    try {
      new EventRouter(eventStore, 'memory');
    } catch (err: any) {
      threwInProdMemory = err.message.includes('QUEUE_MODE=memory is disallowed in production');
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
    }
    assert(threwInProdMemory, 'Production mode must disallow silent QUEUE_MODE=memory fallback');
    console.log('✓ 7. Durable Redis queue guardrail in production verified');

    console.log('\n🎉 ALL CANONICAL APPROVALS, RBAC, IDEMPOTENCY & N8N TESTS PASSED!');
  } finally {
    await eventRouter.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

run().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
