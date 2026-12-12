import assert from 'assert';
import { EventStore } from '../src/core/events/event-store';
import { EventRouter } from '../src/core/events/event-router';
import { BaseEvent, EventSource, EventStatus, EventType } from '../src/core/events/types';
import { BillParserAgent } from '../src/core/agents/bill-parser.agent';
import { InventoryAgent } from '../src/core/agents/inventory.agent';

async function flushImmediate(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setTimeout(resolve, 25));
}

async function runCoreEngineGuardTests() {
  console.log('Running core-engine EventRouter & Agent recursion guard tests...');
  process.env.QUEUE_MODE = 'memory';
  process.env.DB_MODE = 'memory';

  // 1. Exceeding maxDepth halts dispatch and marks event FAILED with MAX_DEPTH_EXCEEDED
  {
    const store = new EventStore();
    const router = new EventRouter(store, 'memory');
    let handlerCalled = false;
    router.getQueue('inventory_agent')?.process(async () => {
      handlerCalled = true;
    });

    await router.route({
      type: EventType.INVENTORY_INTENT,
      source: EventSource.SYSTEM,
      payload: { storeId: 's1', intent: 'STOCK_IN', sku: 'atta', quantity: 5 },
      guardContext: {
        correlationId: 'corr-max-depth',
        depth: 5,
        maxDepth: 5,
        visitedNodes: ['event:WHATSAPP_MESSAGE_RECEIVED'],
      },
    });
    await flushImmediate();

    assert.strictEqual(handlerCalled, false, 'Handler must not be invoked when maxDepth is exceeded');
    const events = await store.getByType(EventType.INVENTORY_INTENT);
    assert.strictEqual(events.length, 1);
    assert.strictEqual(events[0].status, EventStatus.FAILED);
    assert.strictEqual(events[0].metadata?.guardReason, 'MAX_DEPTH_EXCEEDED');
    await router.close();
    console.log('  ✓ EventRouter.route halts on MAX_DEPTH_EXCEEDED and marks event FAILED');
  }

  // 2. Cyclic chain A -> B -> A is intercepted and prevents duplicate execution
  {
    const store = new EventStore();
    const router = new EventRouter(store, 'memory');
    let billParserCount = 0;
    let customerIntelCount = 0;

    router.getQueue('bill_parser')?.process(async (job) => {
      billParserCount++;
      await router.route({
        type: EventType.BILL_PARSED,
        source: EventSource.SYSTEM,
        payload: { amount: 100, mode: 'CASH', confidence: 0.9, phone: '919999999999' },
        guardContext: job.data.guardContext,
      });
    });

    router.getQueue('customer_intelligence')?.process(async (job) => {
      customerIntelCount++;
      // Attempt cyclic re-emission back to WHATSAPP_MESSAGE_RECEIVED (A -> B -> A)
      await router.route({
        type: EventType.WHATSAPP_MESSAGE_RECEIVED,
        source: EventSource.SYSTEM,
        payload: { phone: '919999999999', message: 'Sale ₹100 cash', message_id: 'm1' },
        guardContext: job.data.guardContext,
      });
    });

    await router.route({
      type: EventType.WHATSAPP_MESSAGE_RECEIVED,
      source: EventSource.WHATSAPP,
      payload: { phone: '919999999999', message: 'Sale ₹100 cash', message_id: 'm1' },
    });
    await flushImmediate();

    assert.strictEqual(billParserCount, 1, 'A should execute exactly once');
    assert.strictEqual(customerIntelCount, 1, 'B should execute exactly once');
    const waEvents = await store.getByType(EventType.WHATSAPP_MESSAGE_RECEIVED);
    const failedCycle = waEvents.find((e) => e.status === EventStatus.FAILED);
    assert(failedCycle, 'Cyclic re-emission must be marked FAILED');
    assert.strictEqual(failedCycle.metadata?.guardReason, 'CYCLE_DETECTED');
    await router.close();
    console.log('  ✓ EventRouter.route intercepts A -> B -> A cycle with CYCLE_DETECTED');
  }

  // 3. BillParserAgent propagates guardContext
  {
    const store = new EventStore();
    const router = new EventRouter(store, 'memory');
    const billParser = new BillParserAgent(null as any, router);
    let capturedBillEvent: BaseEvent | null = null;

    router.getQueue('bill_parser')?.process(async (job) => {
      await billParser.process(job);
    });
    router.getQueue('customer_intelligence')?.process(async (job) => {
      capturedBillEvent = job.data;
    });

    await router.route({
      type: EventType.WHATSAPP_MESSAGE_RECEIVED,
      source: EventSource.WHATSAPP,
      payload: { phone: '919876543210', message: 'Sale ₹450 cash', message_id: 'msg-42' },
      guardContext: {
        correlationId: 'corr-bill-01',
        depth: 0,
        maxDepth: 5,
        visitedNodes: [],
      },
    });
    await flushImmediate();

    assert(capturedBillEvent, 'BILL_PARSED must be dispatched to customer_intelligence');
    const evt = capturedBillEvent as BaseEvent;
    assert.strictEqual(evt.guardContext?.correlationId, 'corr-bill-01');
    assert.strictEqual(evt.guardContext?.depth, 2);
    assert(evt.guardContext?.visitedNodes?.includes('event:WHATSAPP_MESSAGE_RECEIVED'));
    assert(evt.guardContext?.visitedNodes?.includes('event:BILL_PARSED'));
    await router.close();
    console.log('  ✓ BillParserAgent propagates correlationId, depth, and visitedNodes');
  }

  // 4. InventoryAgent.handleOnboarded self-loop is blocked at router level without systemNotice
  {
    const store = new EventStore();
    const router = new EventRouter(store, 'memory');
    let seedCalls = 0;
    let intentCalls = 0;

    const inventoryAgent = new InventoryAgent({} as any, router);
    (inventoryAgent as any).inventory = {
      seedFromTemplate: async () => {
        seedCalls++;
        return { seededCount: 3 };
      },
      createProduct: async () => {
        intentCalls++;
      },
    };

    router.getQueue('inventory_agent')?.process(async (job) => {
      await inventoryAgent.process(job);
    });

    await router.route({
      type: EventType.STORE_ONBOARDED,
      source: EventSource.SYSTEM,
      payload: { storeId: 'store-1', phone: '919999999999', storeName: 'Test', templateKey: 'kirana' },
    });
    await flushImmediate();

    assert.strictEqual(seedCalls, 1, 'Template seeding should run once');
    assert.strictEqual(intentCalls, 0, 'Self-emitted INVENTORY_INTENT back into inventory_agent must be blocked by queue cycle guard');
    await router.close();
    console.log('  ✓ InventoryAgent self-loop blocked by router-level cycle guard (no systemNotice needed)');
  }

  // 5. Parallel fan-out (MEDIA_RECEIVED -> ocr_agent + vision_agent) does not double-increment depth
  {
    const store = new EventStore();
    const router = new EventRouter(store, 'memory');
    const receivedDepths: number[] = [];

    router.getQueue('ocr_agent')?.process(async (job) => {
      receivedDepths.push(job.data.guardContext?.depth ?? -1);
    });
    router.getQueue('vision_agent')?.process(async (job) => {
      receivedDepths.push(job.data.guardContext?.depth ?? -1);
    });

    await router.route({
      type: EventType.MEDIA_RECEIVED,
      source: EventSource.WHATSAPP,
      payload: { kind: 'image', url: 'https://example.com/bill.jpg' },
    });
    await flushImmediate();

    assert.deepStrictEqual(receivedDepths, [1, 1], 'Both parallel fan-out branches should receive depth 1');
    await router.close();
    console.log('  ✓ Parallel fan-out preserves independent branch depth and lineage');
  }

  console.log('\n🎉 ALL CORE-ENGINE RECURSION GUARD TESTS PASSED!\n');
}

runCoreEngineGuardTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
