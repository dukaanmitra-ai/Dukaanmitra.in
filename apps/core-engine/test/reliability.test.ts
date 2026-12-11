import assert from 'assert';
import express from 'express';
import http from 'http';
import { EventStore } from '../src/core/events/event-store';
import { EventRouter } from '../src/core/events/event-router';
import { EventType, EventSource, EventStatus } from '../src/core/events/types';
import { createAppRoutes } from '../src/api/routes/app.routes';
import { errorHandler } from '../src/api/middleware/error-handler';

async function waitFor(predicate: () => Promise<boolean> | boolean, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
}

function requestJson(
  port: number,
  options: { method?: string; path: string; headers?: Record<string, string>; rawBody?: string }
): Promise<{ status: number; body: any; raw: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: options.path,
        method: options.method || 'GET',
        headers: options.headers || {},
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => {
          raw += chunk;
        });
        res.on('end', () => {
          let body: any = null;
          try {
            body = JSON.parse(raw);
          } catch {
            body = raw;
          }
          resolve({ status: res.statusCode || 0, body, raw });
        });
      }
    );
    req.on('error', reject);
    if (options.rawBody !== undefined) {
      req.write(options.rawBody);
    }
    req.end();
  });
}

async function run() {
  console.log('🧪 Running Core Engine Reliability & Retry Test Suite...');
  process.env.DB_MODE = 'memory';
  process.env.ADMIN_API_KEY = 'test-admin-secret-key';

  // 1. InMemoryQueue 3-attempt exponential backoff + EventStore FAILED persistence
  const eventStore = new EventStore();
  const eventRouter = new EventRouter(eventStore, 'memory', {
    maxAttempts: 3,
    retryBaseDelayMs: 20,
  });

  const billQueue = eventRouter.getQueue('bill_parser');
  assert(billQueue, 'bill_parser queue must exist');

  let attempts = 0;
  let shouldFail = true;
  let succeededEventId: string | null = null;
  const attemptTimestamps: number[] = [];

  billQueue.process(async (job) => {
    attempts += 1;
    attemptTimestamps.push(Date.now());
    if (shouldFail) {
      throw new Error(`Simulated transient failure #${attempts}`);
    }
    succeededEventId = job.data.id || null;
    if (job.data.id) {
      await eventStore.updateStatus(job.data.id, EventStatus.COMPLETED);
    }
  });

  const saved = await eventRouter.route({
    type: EventType.WHATSAPP_MESSAGE_RECEIVED,
    source: EventSource.WHATSAPP,
    payload: {
      phone: '+919876543210',
      message: 'Sale 500 cash',
      message_id: 'wamid_retry_test',
    },
  });
  assert(saved.id, 'Saved event must have an id');

  await waitFor(async () => {
    const current = await eventStore.getById(saved.id!);
    return current?.status === EventStatus.FAILED;
  });

  assert.strictEqual(attempts, 3, `Expected 3 retry attempts, got ${attempts}`);
  const failedEvent = await eventStore.getById(saved.id!);
  assert(failedEvent, 'Failed event must remain in EventStore');
  assert.strictEqual(failedEvent.status, EventStatus.FAILED);
  assert.strictEqual(failedEvent.metadata?.attempts, 3);
  assert.strictEqual(failedEvent.metadata?.failedQueue, 'bill_parser');
  assert(
    String(failedEvent.metadata?.lastError).includes('Simulated transient failure #3'),
    'Failed metadata must include lastError message'
  );
  assert(attemptTimestamps[2] - attemptTimestamps[0] >= 40, 'Exponential backoff delay must occur between attempts');
  console.log('✓ InMemoryQueue retried 3 times with exponential backoff and persisted FAILED status & metadata');

  // 2. Queue status visibility
  const queueStatus = eventRouter.getQueueStatus();
  assert.strictEqual(queueStatus.mode, 'memory');
  assert.strictEqual(queueStatus.fallbackActive, false);
  assert(queueStatus.queues.includes('bill_parser'));
  console.log('✓ EventRouter.getQueueStatus() exposes mode and queue list');

  // 3. Express App + Admin Replay Endpoint + Centralized Error Middleware
  const app = express();
  app.use(express.json());
  app.use('/api', createAppRoutes(eventRouter, {} as any));
  app.get('/api/boom', () => {
    throw new Error('Sensitive internal DB password leaked in stack');
  });
  app.use(errorHandler);

  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = (server.address() as any).port as number;

  try {
    // 3a. Admin replay rejects unauthenticated request
    const unauthRes = await requestJson(port, {
      method: 'POST',
      path: `/api/admin/events/${saved.id}/retry`,
    });
    assert.strictEqual(unauthRes.status, 401, 'Unauthenticated replay must return 401');
    assert.strictEqual(unauthRes.body.success, false);
    assert.strictEqual(unauthRes.body.error.code, 'UNAUTHORIZED');
    console.log('✓ POST /api/admin/events/:id/retry rejects unauthenticated requests with 401');

    // 3b. Admin replay returns 404 for unknown event
    const missingRes = await requestJson(port, {
      method: 'POST',
      path: '/api/admin/events/evt_does_not_exist/retry',
      headers: { Authorization: 'Bearer test-admin-secret-key' },
    });
    assert.strictEqual(missingRes.status, 404, 'Unknown event replay must return 404');
    assert.strictEqual(missingRes.body.error.code, 'EVENT_NOT_FOUND');

    // 3c. Admin replay succeeds for FAILED event
    shouldFail = false;
    const replayRes = await requestJson(port, {
      method: 'POST',
      path: `/api/admin/events/${saved.id}/retry`,
      headers: { Authorization: 'Bearer test-admin-secret-key' },
    });
    assert.strictEqual(replayRes.status, 202, `Expected 202 on replay, got ${replayRes.status}`);
    assert.strictEqual(replayRes.body.success, true);

    await waitFor(async () => {
      const current = await eventStore.getById(saved.id!);
      return current?.status === EventStatus.COMPLETED;
    });
    assert.strictEqual(succeededEventId, saved.id);
    console.log('✓ POST /api/admin/events/:id/retry replayed FAILED event and completed successfully');

    // 3d. Malformed JSON returns structured 400 JSON from error middleware
    const badJsonRes = await requestJson(port, {
      method: 'POST',
      path: '/api/sales',
      headers: { 'Content-Type': 'application/json' },
      rawBody: '{"amount": 500, broken',
    });
    assert.strictEqual(badJsonRes.status, 400, `Expected 400 for malformed JSON, got ${badJsonRes.status}`);
    assert.strictEqual(badJsonRes.body.success, false);
    assert.strictEqual(badJsonRes.body.error.code, 'INVALID_JSON');
    console.log('✓ Malformed JSON returns structured 400 JSON from Express error middleware');

    // 3e. Unhandled route error returns structured 500 JSON without leaking stack or internal message
    const boomRes = await requestJson(port, {
      method: 'GET',
      path: '/api/boom',
    });
    assert.strictEqual(boomRes.status, 500, `Expected 500 for thrown route error, got ${boomRes.status}`);
    assert.strictEqual(boomRes.body.success, false);
    assert.strictEqual(boomRes.body.error.code, 'INTERNAL_SERVER_ERROR');
    assert(!boomRes.raw.includes('Sensitive internal DB password'), '500 response must not leak internal error message');
    assert(!boomRes.raw.includes('at '), '500 response must not leak stack trace');
    console.log('✓ Unhandled Express route error returns safe structured 500 JSON without stack trace');
  } finally {
    await eventRouter.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  console.log('🎉 All Core Engine Reliability & Retry tests PASSED!');
}

run().catch((err) => {
  console.error('❌ Reliability test failed:', err);
  process.exit(1);
});
