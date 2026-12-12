import assert from 'assert';
import axios from 'axios';
import { OpenWABridge } from '../src/channels/whatsapp/openwa.bridge';
import { BillParserAgent } from '../src/core/agents/bill-parser.agent';
import { CustomerIntelligenceAgent } from '../src/core/agents/customer-intelligence.agent';
import { BillParsedSchema, EventSource, EventType } from '../src/core/events/types';

async function runTests() {
  console.log('🚀 Testing Core-Engine Canonical Khata Integration...\n');

  // 1. OpenWABridge persists/routes BILL_PARSED BEFORE replying to WhatsApp
  console.log('1️⃣ Testing OpenWABridge.handleTextCommerce persistence-before-reply...');
  const callOrder: string[] = [];
  const routedEvents: any[] = [];
  const sentReplies: string[] = [];

  const mockEventRouter = {
    route: async (evt: any) => {
      callOrder.push('route');
      routedEvents.push(evt);
    },
  } as any;

  const origPost = axios.post;
  try {
    (axios as any).post = async (url: string, body: any) => {
      assert(url.endsWith('/api/v1/ai/khata/parse'), `Expected canonical parser endpoint, got ${url}`);
      if (body.message.includes('500') && body.message.includes('udhaar')) {
        return {
          data: {
            intent: 'UDHAAR_ENTRY',
            entry_type: 'debit',
            customer_name: 'Rahul',
            phone: null,
            amount: 500,
            items: ['chini'],
            mode: 'UDHAAR',
            confidence: 0.92,
            requires_approval: true,
          },
        };
      }
      if (body.message.includes('jama')) {
        return {
          data: {
            intent: 'JAMA_ENTRY',
            entry_type: 'credit',
            customer_name: 'Rahul',
            phone: null,
            amount: 500,
            items: [],
            mode: 'CASH',
            confidence: 0.94,
            requires_approval: true,
          },
        };
      }
      return {
        data: {
          intent: 'CLARIFICATION_REQUIRED',
          entry_type: null,
          amount: null,
          confidence: 0.3,
          requires_approval: false,
          message: 'Kripya exact amount batayein.',
        },
      };
    };

    const bridge = new OpenWABridge({} as any, mockEventRouter, 'http://localhost:2785', 'http://localhost:8000');
    bridge.sendText = async (_to: string, text: string) => {
      callOrder.push('sendText');
      sentReplies.push(text);
      return true;
    };

    const udhaarRes = await bridge.handleWebhook({
      event: 'message',
      session: 'default',
      payload: {
        id: 'm1',
        timestamp: Date.now(),
        from: '919876543210@c.us',
        to: 'shop@c.us',
        body: 'Rahul 500 chini udhaar',
        type: 'chat',
        sender: { pushname: 'Merchant' },
      },
    });
    assert.strictEqual(udhaarRes.handled, true);
    assert.deepStrictEqual(callOrder, ['route', 'sendText'], 'EventRouter.route MUST complete before sendText');
    assert.strictEqual(routedEvents[0].type, EventType.BILL_PARSED);
    assert.strictEqual(routedEvents[0].payload.entryIntent, 'UDHAAR_ENTRY');
    assert.strictEqual(routedEvents[0].payload.entryType, 'debit');
    assert.strictEqual(routedEvents[0].payload.amount, 500);
    BillParsedSchema.parse(routedEvents[0]);
    console.log('   ✓ OpenWABridge persisted UDHAAR_ENTRY via EventRouter before sending confirmation');

    // Jama repayment via OpenWABridge
    callOrder.length = 0;
    const jamaRes = await bridge.handleWebhook({
      event: 'message',
      session: 'default',
      payload: {
        id: 'm2',
        timestamp: Date.now(),
        from: '919876543210@c.us',
        to: 'shop@c.us',
        body: 'Rahul ne 500 jama kiye',
        type: 'chat',
        sender: { pushname: 'Merchant' },
      },
    });
    assert.strictEqual(jamaRes.handled, true);
    assert.deepStrictEqual(callOrder, ['route', 'sendText']);
    assert.strictEqual(routedEvents[1].payload.entryIntent, 'JAMA_ENTRY');
    assert.strictEqual(routedEvents[1].payload.entryType, 'credit');
    console.log('   ✓ OpenWABridge persisted JAMA_ENTRY via EventRouter before sending confirmation');

    // Missing amount -> clarification only, zero routed events
    const prevRouteCount = routedEvents.length;
    await bridge.handleWebhook({
      event: 'message',
      session: 'default',
      payload: {
        id: 'm3',
        timestamp: Date.now(),
        from: '919876543210@c.us',
        to: 'shop@c.us',
        body: 'Mishra ji ne daal udhaar li',
        type: 'chat',
        sender: { pushname: 'Merchant' },
      },
    });
    assert.strictEqual(routedEvents.length, prevRouteCount, 'Clarification must not route a write event');
    console.log('   ✓ OpenWABridge sends clarification without routing on missing amount');

    // Persistence failure -> NO fake confirmation
    const failingRouter = {
      route: async () => {
        throw new Error('DB unavailable');
      },
    } as any;
    const failingBridge = new OpenWABridge({} as any, failingRouter, 'http://localhost:2785', 'http://localhost:8000');
    let failReply = '';
    failingBridge.sendText = async (_to: string, text: string) => {
      failReply = text;
      return true;
    };
    const failRes = await failingBridge.handleWebhook({
      event: 'message',
      session: 'default',
      payload: {
        id: 'm4',
        timestamp: Date.now(),
        from: '919876543210@c.us',
        to: 'shop@c.us',
        body: 'Rahul 500 chini udhaar',
        type: 'chat',
        sender: { pushname: 'Merchant' },
      },
    });
    assert.strictEqual(failRes.handled, false);
    assert(!failReply.includes('Khata Entry Recorded'), 'Must not send fake confirmation when persistence fails');
    console.log('   ✓ OpenWABridge refuses to send fake confirmation when EventRouter.route fails');
  } finally {
    (axios as any).post = origPost;
  }

  // 2. BillParserAgent preserves entryIntent for both UDHAAR_ENTRY and JAMA_ENTRY
  console.log('\n2️⃣ Testing BillParserAgent entryIntent preservation...');
  const emittedBills: any[] = [];
  const billParser = new BillParserAgent({} as any, {
    route: async (evt: any) => emittedBills.push(evt),
  } as any);

  await billParser.process({
    data: {
      id: 'evt_u1',
      type: EventType.WHATSAPP_MESSAGE_RECEIVED,
      source: EventSource.WHATSAPP,
      payload: { phone: '9876543210', message: 'Ramesh ko 300 ka atta udhaar diya', message_id: 'w1' },
    },
  } as any);

  await billParser.process({
    data: {
      id: 'evt_j1',
      type: EventType.WHATSAPP_MESSAGE_RECEIVED,
      source: EventSource.WHATSAPP,
      payload: { phone: '9876543210', message: 'Ramesh ne 200 jama kiya cash', message_id: 'w2' },
    },
  } as any);

  assert.strictEqual(emittedBills.length, 2);
  assert.strictEqual(emittedBills[0].payload.entryIntent, 'UDHAAR_ENTRY');
  assert.strictEqual(emittedBills[0].payload.entryType, 'debit');
  assert.strictEqual(emittedBills[1].payload.entryIntent, 'JAMA_ENTRY');
  assert.strictEqual(emittedBills[1].payload.entryType, 'credit');
  BillParsedSchema.parse(emittedBills[0]);
  BillParsedSchema.parse(emittedBills[1]);
  console.log('   ✓ BillParserAgent emits BILL_PARSED with entryIntent for UDHAAR_ENTRY and JAMA_ENTRY');

  // 3. CustomerIntelligenceAgent handles UDHAAR_ENTRY (+balance) vs JAMA_ENTRY (-balance)
  console.log('\n3️⃣ Testing CustomerIntelligenceAgent.handleBillParsed for UDHAAR vs JAMA...');
  const customerRecord: any = {
    id: 'cust_1',
    phone: '9876543210',
    name: 'Ramesh',
    totalSales: 0,
    totalOrders: 0,
    preferredMode: null,
    metadata: { udhaarBalance: 0 },
  };
  const createdSales: any[] = [];
  const customerEvents: any[] = [];

  const mockPrisma = {
    customer: {
      findUnique: async () => ({ ...customerRecord }),
      create: async (args: any) => Object.assign(customerRecord, args.data),
      update: async (args: any) => {
        if (args.data.totalSales?.increment) {
          customerRecord.totalSales += args.data.totalSales.increment;
        }
        if (args.data.totalOrders?.increment) {
          customerRecord.totalOrders += args.data.totalOrders.increment;
        }
        if (args.data.metadata) {
          customerRecord.metadata = args.data.metadata;
        }
        if (args.data.averageOrderValue !== undefined) {
          customerRecord.averageOrderValue = args.data.averageOrderValue;
        }
        return { ...customerRecord };
      },
    },
    sale: {
      create: async (args: any) => {
        const s = { id: `sale_${createdSales.length + 1}`, ...args.data };
        createdSales.push(s);
        return s;
      },
    },
  } as any;

  const ciAgent = new CustomerIntelligenceAgent(mockPrisma, {
    route: async (evt: any) => customerEvents.push(evt),
  } as any);

  // Udhaar debit of 500
  await ciAgent.process({
    data: {
      id: 'evt_b1',
      type: EventType.BILL_PARSED,
      source: EventSource.WHATSAPP,
      payload: {
        amount: 500,
        mode: 'UDHAAR',
        confidence: 0.92,
        phone: '9876543210',
        customerName: 'Ramesh',
        entryIntent: 'UDHAAR_ENTRY',
        entryType: 'debit',
      },
    },
  } as any);

  assert.strictEqual(customerRecord.metadata.udhaarBalance, 500);
  assert.strictEqual(customerRecord.metadata.creditBalance, 500);
  assert.strictEqual(customerRecord.totalSales, 0, 'UDHAAR_ENTRY must not inflate instant totalSales');

  // Jama credit of 200 -> lowers udhaarBalance to 300 without increasing totalSales
  await ciAgent.process({
    data: {
      id: 'evt_b2',
      type: EventType.BILL_PARSED,
      source: EventSource.WHATSAPP,
      payload: {
        amount: 200,
        mode: 'CASH',
        confidence: 0.94,
        phone: '9876543210',
        customerName: 'Ramesh',
        entryIntent: 'JAMA_ENTRY',
        entryType: 'credit',
      },
    },
  } as any);

  assert.strictEqual(customerRecord.metadata.udhaarBalance, 300);
  assert.strictEqual(customerRecord.metadata.creditBalance, 300);
  assert.strictEqual(customerRecord.totalSales, 0, 'JAMA_ENTRY must not inflate totalSales as debt');
  assert.strictEqual(customerEvents[1].metadata.entryIntent, 'JAMA_ENTRY');
  assert.strictEqual(customerEvents[1].metadata.udhaarBalance, 300);
  console.log('   ✓ CustomerIntelligenceAgent handles UDHAAR_ENTRY (+500) and JAMA_ENTRY (-200 -> 300) cleanly');

  console.log('\n🎉 ALL CORE-ENGINE CANONICAL KHATA TESTS PASSED!\n');
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
