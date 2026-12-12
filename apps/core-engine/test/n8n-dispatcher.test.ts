import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { EventStore } from '../src/core/events/event-store';
import { EventRouter } from '../src/core/events/event-router';
import { EventSource, EventStatus, EventType } from '../src/core/events/types';
import { N8nWebhookDispatcher } from '../src/core/outbox/n8n-webhook-dispatcher';
import { signHmacSha256, verifyHmacSha256 } from '../src/core/outbox/rbac';
import { OpenWABridge } from '../src/channels/whatsapp/openwa.bridge';

async function runTests() {
  console.log('🧪 Starting N8nWebhookDispatcher, OpenWABridge & Workflow Guard Test Suite...\n');

  const SECRET = 'test-n8n-secret-2026';

  // ───────────────────────────────────────────────────────────────────────────
  // 1. N8nWebhookDispatcher signs payloads, attaches 5-tier RBAC & Idempotency-Key,
  //    and retries with exponential backoff before marking FAILED.
  // ───────────────────────────────────────────────────────────────────────────
  console.log('1️⃣ Testing N8nWebhookDispatcher HMAC signing, 5-tier RBAC, and exponential backoff...');
  const capturedRequests: Array<{ url: string; rawBody: string; headers: Record<string, string> }> = [];
  const sleepCalls: number[] = [];

  const mockStoreUpdates: Array<{ id: string; status: EventStatus }> = [];
  const mockEventStore = {
    saveWithIdempotency: async (ev: any) => ({ event: { ...ev, id: ev.id || 'evt_test_1' }, duplicate: false }),
    updateStatus: async (id: string, status: EventStatus) => {
      mockStoreUpdates.push({ id, status });
    },
  } as unknown as EventStore;

  const successDispatcher = new N8nWebhookDispatcher(mockEventStore, {
    webhookSecret: SECRET,
    workflowConfig: { baseUrl: 'http://n8n.internal:5678/webhook' },
    maxAttempts: 3,
    baseBackoffMs: 100,
    sleep: async (ms) => {
      sleepCalls.push(ms);
    },
    httpPost: async (url, rawBody, headers) => {
      capturedRequests.push({ url, rawBody, headers });
      return { status: 200, data: { ok: true } };
    },
  });

  const dispatchRes = await successDispatcher.dispatchEvent({
    id: 'evt_onboard_1',
    idempotencyKey: 'onboard:store_999',
    type: EventType.STORE_ONBOARDED,
    source: EventSource.APP,
    payload: { storeId: 'store_999', storeName: 'Verma Kirana', phone: '+919876543210', templateKey: 'kirana' },
    metadata: { actorId: 'rep_12', actorRole: 'sales_rep' },
  });

  assert.strictEqual(dispatchRes.dispatched, true);
  assert.strictEqual(dispatchRes.statusCode, 200);
  assert.strictEqual(capturedRequests.length, 1);
  assert.strictEqual(capturedRequests[0].url, 'http://n8n.internal:5678/webhook/merchant-onboarding-handoff');
  assert.strictEqual(capturedRequests[0].headers['Idempotency-Key'], 'onboard:store_999');
  assert.strictEqual(capturedRequests[0].headers['X-Actor-Id'], 'rep_12');
  assert.strictEqual(capturedRequests[0].headers['X-Actor-Role'], 'sales_rep');
  assert.strictEqual(
    verifyHmacSha256(capturedRequests[0].rawBody, capturedRequests[0].headers['X-DukaanMitra-Signature'], SECRET),
    true,
    'HMAC-SHA256 signature must verify cleanly'
  );
  assert.strictEqual(mockStoreUpdates[mockStoreUpdates.length - 1].status, EventStatus.COMPLETED);

  // Test bounded retries with exponential backoff -> FAILED status
  let failAttempts = 0;
  const failingDispatcher = new N8nWebhookDispatcher(mockEventStore, {
    webhookSecret: SECRET,
    workflowConfig: { baseUrl: 'http://n8n.internal:5678/webhook' },
    maxAttempts: 3,
    baseBackoffMs: 100,
    sleep: async (ms) => {
      sleepCalls.push(ms);
    },
    httpPost: async () => {
      failAttempts += 1;
      return { status: 503, data: { error: 'n8n restarting' } };
    },
  });

  const failRes = await failingDispatcher.dispatchEvent({
    id: 'evt_fail_1',
    idempotencyKey: 'fail:key:1',
    type: EventType.DELIVERY_STATUS_UPDATED,
    source: EventSource.SYSTEM,
    payload: { orderId: 'ord_1', status: 'DISPATCHED' },
    metadata: { actorId: 'del_1', actorRole: 'delivery_lead' },
  });

  assert.strictEqual(failRes.dispatched, false);
  assert.strictEqual(failAttempts, 3, 'Must execute bounded 3 attempts');
  assert.deepStrictEqual(sleepCalls, [100, 200], 'Backoff must double exponentially (100ms, 200ms)');
  assert.strictEqual(mockStoreUpdates[mockStoreUpdates.length - 1].status, EventStatus.FAILED);
  console.log('   ✓ N8nWebhookDispatcher HMAC signing, 5-tier RBAC, exponential backoff, and FAILED state verified');

  // ───────────────────────────────────────────────────────────────────────────
  // 2. EventRouter routes STORE_ONBOARDED to n8n_dispatcher queue
  // ───────────────────────────────────────────────────────────────────────────
  console.log('\n2️⃣ Testing EventRouter wiring to n8n_dispatcher queue...');
  const router = new EventRouter(mockEventStore, undefined, { allowMemoryQueue: true });
  const n8nQueue = router.getQueue('n8n_dispatcher');
  assert(n8nQueue, 'EventRouter must expose n8n_dispatcher queue');

  const dispatchedViaQueue: any[] = [];
  n8nQueue.process(async (job) => {
    dispatchedViaQueue.push(job.data);
  });

  await router.route({
    id: 'evt_route_onboard',
    idempotencyKey: 'route:onboard:1',
    type: EventType.STORE_ONBOARDED,
    source: EventSource.APP,
    payload: { storeId: 'store_100', storeName: 'Gupta Mart', phone: '+919900112233', templateKey: 'grocery' },
    metadata: { actorId: 'rep_9', actorRole: 'sales_rep' },
  });
  await new Promise((r) => setTimeout(r, 30));
  assert.strictEqual(dispatchedViaQueue.length, 1, 'STORE_ONBOARDED must be routed to n8n_dispatcher');
  assert.strictEqual(dispatchedViaQueue[0].type, EventType.STORE_ONBOARDED);
  await router.close();
  console.log('   ✓ EventRouter routes STORE_ONBOARDED to n8n_dispatcher queue');

  // ───────────────────────────────────────────────────────────────────────────
  // 3. OpenWABridge routes outbound messages through n8n instead of direct HTTP
  // ───────────────────────────────────────────────────────────────────────────
  console.log('\n3️⃣ Testing OpenWABridge outbound WhatsApp routing through n8n...');
  const bridgeRequests: Array<{ url: string; rawBody: string; headers: Record<string, string> }> = [];
  const bridgeDispatcher = new N8nWebhookDispatcher(undefined, {
    webhookSecret: SECRET,
    workflowConfig: { baseUrl: 'http://n8n.internal:5678/webhook' },
    maxAttempts: 1,
    httpPost: async (url, rawBody, headers) => {
      bridgeRequests.push({ url, rawBody, headers });
      return { status: 200, data: { ok: true } };
    },
  });

  const bridge = new OpenWABridge({} as any, {} as any, 'http://127.0.0.1:1', 'http://127.0.0.1:1', 'default', bridgeDispatcher);
  const sent = await bridge.sendText('919876543210', 'Order confirmed via n8n!', 'default');
  assert.strictEqual(sent, true);
  assert.strictEqual(bridgeRequests.length, 1);
  assert.strictEqual(bridgeRequests[0].url, 'http://n8n.internal:5678/webhook/whatsapp-outbound');
  assert.strictEqual(
    verifyHmacSha256(bridgeRequests[0].rawBody, bridgeRequests[0].headers['X-DukaanMitra-Signature'], SECRET),
    true
  );
  assert.strictEqual(bridgeRequests[0].headers['X-Actor-Role'], 'sales_rep');
  assert(bridgeRequests[0].headers['Idempotency-Key'], 'OpenWABridge must attach Idempotency-Key');
  console.log('   ✓ OpenWABridge.sendText dispatches signed n8n whatsapp-outbound webhook');

  // ───────────────────────────────────────────────────────────────────────────
  // 4. Execute canonical n8n workflow guard nodes (401 on missing/bad HMAC, 403 on unauthorized RBAC)
  // ───────────────────────────────────────────────────────────────────────────
  console.log('\n4️⃣ Executing canonical infra/n8n/workflows/*.workflow.json security guard nodes...');
  const workflowsDir = path.resolve(__dirname, '../../../infra/n8n/workflows');
  const workflowChecks: Array<{ file: string; allowedRole: string; forbiddenRole: string }> = [
    { file: 'merchant-acquisition.workflow.json', allowedRole: 'sales_rep', forbiddenRole: 'client' },
    { file: 'delivery-operations.workflow.json', allowedRole: 'delivery_lead', forbiddenRole: 'sales_rep' },
    { file: 'khata-reconciliation.workflow.json', allowedRole: 'finance', forbiddenRole: 'sales_rep' },
    { file: 'founder-approvals.workflow.json', allowedRole: 'super_admin', forbiddenRole: 'delivery_lead' },
    { file: 'whatsapp-commerce-hub.workflow.json', allowedRole: 'client', forbiddenRole: 'anonymous_guest' },
  ];

  for (const check of workflowChecks) {
    const wfPath = path.join(workflowsDir, check.file);
    const wf = JSON.parse(fs.readFileSync(wfPath, 'utf8'));
    const guardNode = wf.nodes.find((n: any) => n.id === 'node-security-guard');
    assert(guardNode && guardNode.parameters?.jsCode, `${check.file} must define node-security-guard jsCode`);

    const runGuard = (inputJson: any) => {
      const fn = new Function('$input', '$env', 'require', guardNode.parameters.jsCode);
      const out = fn({ first: () => ({ json: inputJson }) }, { N8N_WEBHOOK_SECRET: SECRET }, require);
      return out[0].json;
    };

    const body = { eventId: 'evt_1', idempotencyKey: 'idem_1', actor: { id: 'actor_1', role: check.allowedRole }, payload: {} };
    const rawBody = JSON.stringify(body);
    const validSig = signHmacSha256(rawBody, SECRET);

    // Missing signature -> 401
    const missingSigRes = runGuard({
      headers: { 'x-actor-id': 'actor_1', 'x-actor-role': check.allowedRole, 'idempotency-key': 'idem_1' },
      body,
      rawBody,
    });
    assert.strictEqual(missingSigRes.statusCode, 401, `${check.file} must return 401 when signature is missing`);

    // Unauthorized role -> 403
    const unauthRoleBody = { ...body, actor: { id: 'actor_2', role: check.forbiddenRole } };
    const unauthRoleRaw = JSON.stringify(unauthRoleBody);
    const unauthRoleRes = runGuard({
      headers: {
        'x-dukaanmitra-signature': signHmacSha256(unauthRoleRaw, SECRET),
        'x-actor-id': 'actor_2',
        'x-actor-role': check.forbiddenRole,
        'idempotency-key': 'idem_1',
      },
      body: unauthRoleBody,
      rawBody: unauthRoleRaw,
    });
    assert.strictEqual(unauthRoleRes.statusCode, 403, `${check.file} must return 403 for unauthorized role ${check.forbiddenRole}`);

    // Valid signed & authorized -> 200
    const validRes = runGuard({
      headers: {
        'x-dukaanmitra-signature': validSig,
        'x-actor-id': 'actor_1',
        'x-actor-role': check.allowedRole,
        'idempotency-key': 'idem_1',
      },
      body,
      rawBody,
    });
    assert.strictEqual(validRes.statusCode, 200, `${check.file} must return 200 for valid signed & authorized request`);
    assert.strictEqual(validRes.authorized, true);
  }
  console.log('   ✓ All 5 canonical n8n workflows enforce HMAC-SHA256 (401) and 5-tier RBAC (403) guards');

  console.log('\n🎉 ALL N8N DISPATCHER, OPENWA BRIDGE & WORKFLOW GUARD TESTS PASSED!\n');
}

runTests().catch((err) => {
  console.error('❌ N8n dispatcher test suite failed:', err);
  process.exit(1);
});
