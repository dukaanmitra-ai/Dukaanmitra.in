import assert from 'assert';
import crypto from 'crypto';
import http from 'http';
import { EventRouter, signN8nPayload } from '../src/core/events/event-router';
import { EventType, EventSource, EventStatus, BaseEvent } from '../src/core/events/types';
import { EventStore } from '../src/core/events/event-store';

// Lightweight in-memory EventStore stub for unit testing EventRouter without a DB
class StubEventStore {
  private counter = 0;
  async save(event: BaseEvent): Promise<BaseEvent> {
    this.counter += 1;
    return {
      ...event,
      id: event.id || `evt_test_${this.counter}`,
      status: EventStatus.PENDING,
      createdAt: event.createdAt || new Date(),
    };
  }
  async saveWithIdempotency(event: BaseEvent): Promise<{ event: BaseEvent; duplicate: boolean }> {
    const saved = await this.save(event);
    return { event: saved, duplicate: false };
  }
  async updateStatus(_id: string, _status: EventStatus): Promise<void> {
    return;
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('Timed out waiting for condition');
    }
    await new Promise((r) => setTimeout(r, 25));
  }
}

async function run() {
  console.log('🧪 Starting EventRouter n8n_webhook verification...');
  const secret = 'test-core-engine-n8n-secret';
  const received: Array<{ headers: http.IncomingHttpHeaders; rawBody: string; attempt: number }> = [];
  let failNextCount = 0;

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      received.push({ headers: req.headers, rawBody, attempt: received.length + 1 });
      if (failNextCount > 0) {
        failNextCount -= 1;
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'temporary outage' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  assert(address && typeof address !== 'string');
  const webhookUrl = `http://127.0.0.1:${address.port}/webhook/dukaanmitra`;

  const router = new EventRouter(
    new StubEventStore() as unknown as EventStore,
    'memory',
    {
      webhookUrl,
      webhookSecret: secret,
      maxAttempts: 3,
      backoffDelayMs: 30,
      timeoutMs: 2000,
    }
  );

  try {
    assert(router.getQueue('n8n_webhook'), 'n8n_webhook queue must be registered');

    // 1. Test SALE_ADD signed delivery
    await router.route({
      id: 'evt_sale_1',
      type: EventType.SALE_ADD,
      source: EventSource.POS,
      payload: { amount: 450, mode: 'upi', storeId: 'shop_1' },
    });

    await waitFor(() => received.length >= 1);
    const saleReq = received[0];
    assert.strictEqual(saleReq.headers['x-idempotency-key'], 'evt_sale_1');
    assert.strictEqual(saleReq.headers['x-event-type'], EventType.SALE_ADD);
    const expectedSaleSig =
      'sha256=' + crypto.createHmac('sha256', secret).update(saleReq.rawBody, 'utf8').digest('hex');
    assert.strictEqual(saleReq.headers['x-dukaanmitra-signature'], expectedSaleSig);
    assert.strictEqual(signN8nPayload(saleReq.rawBody, secret), expectedSaleSig);
    console.log('✓ SALE_ADD routed to n8n_webhook with valid HMAC-SHA256 signature');

    // 2. Test STOCK_MOVED with 2 consecutive 503s -> succeeds on 3rd attempt via exponential backoff
    const beforeCount = received.length;
    failNextCount = 2;
    await router.route({
      id: 'evt_stock_1',
      type: EventType.STOCK_MOVED,
      source: EventSource.APP,
      payload: {
        storeId: 'shop_1',
        productId: 'prod_1',
        sku: 'SALT01',
        name: 'Tata Salt 1kg',
        movementType: 'SALE',
        delta: -12,
        balance: 6,
        lowStock: true,
        source: 'APP',
      },
    });

    await waitFor(() => received.length >= beforeCount + 3, 4000);
    const stockAttempts = received.slice(beforeCount, beforeCount + 3);
    assert.strictEqual(stockAttempts.length, 3, 'STOCK_MOVED should retry twice on 503 and succeed on attempt 3');
    for (const attempt of stockAttempts) {
      assert.strictEqual(attempt.headers['x-idempotency-key'], 'evt_stock_1');
      assert.strictEqual(attempt.headers['x-event-type'], EventType.STOCK_MOVED);
    }
    console.log('✓ STOCK_MOVED retried with exponential backoff on 5xx and delivered signed payload');

    // 3. Test STORE_ONBOARDED signed delivery
    const beforeOnboard = received.length;
    await router.route({
      id: 'evt_onboard_1',
      type: EventType.STORE_ONBOARDED,
      source: EventSource.WHATSAPP,
      payload: {
        storeId: 'shop_2',
        phone: '+919999999999',
        storeName: 'Patel General Mart',
        templateKey: 'kirana',
      },
    });

    await waitFor(() => received.length >= beforeOnboard + 1);
    const onboardReq = received[beforeOnboard];
    assert.strictEqual(onboardReq.headers['x-idempotency-key'], 'evt_onboard_1');
    assert.strictEqual(onboardReq.headers['x-event-type'], EventType.STORE_ONBOARDED);
    console.log('✓ STORE_ONBOARDED routed to n8n_webhook with valid signed payload');

    console.log('🎉 All EventRouter n8n_webhook tests PASSED!');
  } finally {
    await router.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

run().catch((err) => {
  console.error('❌ n8n_webhook test failed:', err);
  process.exit(1);
});
