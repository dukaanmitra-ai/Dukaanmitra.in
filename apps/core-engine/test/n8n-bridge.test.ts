import assert from 'assert';
import express from 'express';
import http from 'http';
import { EventStore } from '../src/core/events/event-store';
import { EventRouter, CircuitBreakerError } from '../src/core/events/event-router';
import { EventType, EventSource, EventStatus } from '../src/core/events/types';
import { N8nDispatcher, signN8nPayload } from '../src/core/events/n8n-dispatcher';
import { createIntegrationRoutes } from '../src/api/routes/integration.routes';

const SECRET = 'test-n8n-hmac-secret';

async function httpRequest(
  server: http.Server,
  path: string,
  body: Record<string, any>,
  headers: Record<string, string> = {}
): Promise<{ status: number; json: any }> {
  const addr = server.address() as any;
  const raw = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: addr.port,
        path,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(raw),
          ...headers,
        },
      },
      (res) => {
        let chunks = '';
        res.on('data', (c) => (chunks += c));
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode || 0, json: JSON.parse(chunks) });
          } catch {
            resolve({ status: res.statusCode || 0, json: chunks });
          }
        });
      }
    );
    req.on('error', reject);
    req.write(raw);
    req.end();
  });
}

async function runTests() {
  process.env.QUEUE_MODE = 'memory';
  process.env.DB_MODE = 'memory';

  // 1. Outbound signed dispatch with retry & dead-letter handling
  {
    const store = new EventStore();
    let callCount = 0;
    let lastHeaders: Record<string, string> = {};
    const mockHttp = {
      post: async (_url: string, _data: any, config: any) => {
        callCount++;
        lastHeaders = config.headers;
        if (callCount === 1) throw new Error('Transient n8n timeout');
        return { status: 200, data: { ok: true } } as any;
      },
    };
    const dispatcher = new N8nDispatcher(store, {
      webhookUrl: 'https://n8n.example.local/webhook/ledger-sync',
      webhookSecret: SECRET,
      maxRetries: 3,
      retryDelayMs: 5,
      httpClient: mockHttp as any,
    });

    const saved = await store.save({
      type: EventType.LEDGER_PROPOSAL_APPROVED,
      source: EventSource.SYSTEM,
      payload: { proposalId: 'prop_1', amount: 500, scope: 'finance' },
      metadata: { correlationId: 'corr_1', recursionDepth: 1, visitedNodes: ['proposal_engine'], role: 'finance', tenantId: 'shop_1' },
    });

    const result = await dispatcher.dispatch(saved);
    assert.strictEqual(result.delivered, true);
    assert.strictEqual(result.attempts, 2);
    assert.ok(result.signature.startsWith('sha256='));
    assert.strictEqual(lastHeaders['X-DukaanMitra-Signature'], result.signature);
    assert.strictEqual(dispatcher.getDeadLetters().length, 0);

    // Exhausted retries -> dead-letter queue + FAILED status
    const failingDispatcher = new N8nDispatcher(store, {
      webhookUrl: 'https://n8n.example.local/webhook/down',
      webhookSecret: SECRET,
      maxRetries: 2,
      retryDelayMs: 1,
      httpClient: { post: async () => { throw new Error('Connection refused'); } } as any,
    });
    const savedFail = await store.save({
      type: EventType.LEDGER_PROPOSAL_APPROVED,
      source: EventSource.SYSTEM,
      payload: { proposalId: 'prop_2', amount: 100, scope: 'finance' },
      metadata: { correlationId: 'corr_2', recursionDepth: 1, visitedNodes: ['proposal_engine'], role: 'super_admin', tenantId: 'shop_1' },
    });
    const failResult = await failingDispatcher.dispatch(savedFail);
    assert.strictEqual(failResult.delivered, false);
    assert.strictEqual(failingDispatcher.getDeadLetters().length, 1);
    const updatedFail = await store.getById(savedFail.id!);
    assert.strictEqual(updatedFail?.status, EventStatus.FAILED);
    console.log('✅ Test 1 passed: Signed outbound n8n dispatch, retry, and dead-letter queue');
  }

  // 2. Inbound n8n callback HMAC authentication (401 on invalid, 202 on valid)
  {
    const store = new EventStore();
    const router = new EventRouter(store, 'memory', 3);
    const app = express();
    app.use(express.json());
    app.use('/api/integration', createIntegrationRoutes(router, { n8nWebhookSecret: SECRET }));

    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });

    try {
      const payload = {
        type: EventType.N8N_CALLBACK_RECEIVED,
        payload: { workflowId: 'wf_mrr', variancePct: 7.2 },
        metadata: {
          correlationId: 'corr_mrr_1',
          recursionDepth: 1,
          visitedNodes: ['mrr_copilot'],
          workflowNode: 'n8n_mrr_followup',
          tenantId: 'shop_1',
          role: 'super_admin',
        },
      };

      // Invalid HMAC signature -> 401
      const badRes = await httpRequest(server, '/api/integration/n8n/callback', payload, {
        'X-N8N-Signature': 'sha256=0000000000000000000000000000000000000000000000000000000000000000',
      });
      assert.strictEqual(badRes.status, 401);

      // Missing HMAC signature -> 401
      const missingRes = await httpRequest(server, '/api/integration/n8n/callback', payload);
      assert.strictEqual(missingRes.status, 401);

      // Valid HMAC signature -> 202 and stored in EventStore
      const validSig = signN8nPayload(JSON.stringify(payload), SECRET);
      const okRes = await httpRequest(server, '/api/integration/n8n/callback', payload, {
        'X-N8N-Signature': validSig,
      });
      assert.strictEqual(okRes.status, 202);
      assert.ok(okRes.json.eventId);

      const stored = await store.getById(okRes.json.eventId);
      assert.strictEqual(stored?.status, EventStatus.COMPLETED);
      console.log('✅ Test 2 passed: Inbound n8n callback HMAC validation (401 invalid, 202 valid)');
    } finally {
      server.close();
      await router.close();
    }
  }

  // 3. Circuit breaker halts depth > cap (3) and repeated node cycle, marks FAILED, emits alert
  {
    const store = new EventStore();
    const router = new EventRouter(store, 'memory', 3);

    // 3a. Depth exceeds cap (depth 4 > 3)
    let depthTripped: CircuitBreakerError | null = null;
    try {
      await router.route({
        type: EventType.N8N_CALLBACK_RECEIVED,
        source: EventSource.N8N,
        payload: { step: 'loop' },
        metadata: {
          correlationId: 'corr_depth_loop',
          recursionDepth: 4,
          visitedNodes: ['node_a', 'node_b', 'node_c'],
          workflowNode: 'node_d',
        },
      });
    } catch (err) {
      if (err instanceof CircuitBreakerError) depthTripped = err;
    }
    assert.ok(depthTripped, 'Expected CircuitBreakerError on recursionDepth > 3');
    const failedDepthEvt = await store.getById(depthTripped!.eventId!);
    assert.strictEqual(failedDepthEvt?.status, EventStatus.FAILED);
    const alertsAfterDepth = await store.getByType(EventType.CIRCUIT_BREAKER_TRIPPED);
    assert.strictEqual(alertsAfterDepth.length, 1);

    // 3b. Repeated workflow node cycle
    let cycleTripped: CircuitBreakerError | null = null;
    try {
      await router.route({
        type: EventType.N8N_CALLBACK_RECEIVED,
        source: EventSource.N8N,
        payload: { step: 'cycle' },
        metadata: {
          correlationId: 'corr_cycle_loop',
          recursionDepth: 2,
          visitedNodes: ['mrr_copilot', 'n8n_node_1'],
          workflowNode: 'mrr_copilot',
        },
      });
    } catch (err) {
      if (err instanceof CircuitBreakerError) cycleTripped = err;
    }
    assert.ok(cycleTripped, 'Expected CircuitBreakerError on repeated workflow node');
    const failedCycleEvt = await store.getById(cycleTripped!.eventId!);
    assert.strictEqual(failedCycleEvt?.status, EventStatus.FAILED);
    const alertsAfterCycle = await store.getByType(EventType.CIRCUIT_BREAKER_TRIPPED);
    assert.strictEqual(alertsAfterCycle.length, 2);

    await router.close();
    console.log('✅ Test 3 passed: Circuit breaker halts depth overflow & node cycles with FAILED + alert');
  }

  // 4. RBAC blocks sales_rep / delivery_lead / client from financial n8n dispatches
  {
    const store = new EventStore();
    const router = new EventRouter(store, 'memory', 3);

    for (const role of ['sales_rep', 'delivery_lead', 'client']) {
      let denied = false;
      try {
        await router.route({
          type: EventType.LEDGER_PROPOSAL_APPROVED,
          source: EventSource.SYSTEM,
          payload: { amount: 1000, scope: 'finance' },
          metadata: { correlationId: `corr_${role}`, recursionDepth: 1, visitedNodes: ['ui'], role },
        });
      } catch (err: any) {
        denied = err?.message?.includes('RBAC Denied');
      }
      assert.strictEqual(denied, true, `Expected RBAC denial for role '${role}'`);
    }

    // Permitted role (sales_rep -> onboarding) succeeds
    const allowed = await router.route({
      type: EventType.WORKFLOW_TRIGGERED,
      source: EventSource.APP,
      payload: { scope: 'onboarding', shopName: 'Gupta Kirana' },
      metadata: { correlationId: 'corr_sales_ok', recursionDepth: 1, visitedNodes: ['studio_os'], role: 'sales_rep' },
    });
    assert.ok(allowed.id);

    await router.close();
    console.log('✅ Test 4 passed: 5-tier RBAC enforces n8n dispatch scopes');
  }

  console.log('ALL N8N BRIDGE TESTS PASSED!');
}

runTests().catch((err) => {
  console.error('N8N bridge tests failed:', err);
  process.exit(1);
});
