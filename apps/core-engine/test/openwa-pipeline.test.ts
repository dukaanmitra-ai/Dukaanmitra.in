import assert from 'assert';
import axios from 'axios';
import { EventStore } from '../src/core/events/event-store';
import { EventRouter } from '../src/core/events/event-router';
import { EventType, EventSource, EventStatus } from '../src/core/events/types';
import { OpenWABridge } from '../src/channels/whatsapp/openwa.bridge';
import { BillParserAgent } from '../src/core/agents/bill-parser.agent';
import { CustomerIntelligenceAgent } from '../src/core/agents/customer-intelligence.agent';
import { ReplyGeneratorAgent } from '../src/core/agents/reply-generator.agent';
import { WhatsAppSender } from '../src/channels/whatsapp/sender';
import { VoiceAgent } from '../src/core/agents/voice.agent';
import { OcrAgent } from '../src/core/agents/ocr.agent';

async function flushQueue(): Promise<void> {
  for (let i = 0; i < 10; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

async function runTests() {
  console.log('🧪 Running OpenWA Unified Event Pipeline & Production Fail-Fast Tests...\n');

  // -------------------------------------------------------------------------
  // 1. End-to-end Khata message through OpenWABridge -> EventRouter -> Agents -> WhatsAppSender
  // -------------------------------------------------------------------------
  console.log('1️⃣ Testing end-to-end Khata text persistence BEFORE outbound confirmation...');
  process.env.NODE_ENV = 'test';
  process.env.DB_MODE = 'memory';
  process.env.QUEUE_MODE = 'memory';

  const timeline: string[] = [];
  const dbMessages = new Map<string, any>();
  const dbCustomers = new Map<string, any>();
  const dbSales = new Map<string, any>();

  const mockPrisma: any = {
    whatsAppMessage: {
      findUnique: async ({ where }: any) => dbMessages.get(where.messageId) || null,
      create: async ({ data }: any) => {
        timeline.push(`db:whatsAppMessage:${data.direction}`);
        dbMessages.set(data.messageId, { id: `wm_${dbMessages.size + 1}`, ...data });
        return dbMessages.get(data.messageId);
      },
    },
    customer: {
      findUnique: async ({ where }: any) => dbCustomers.get(where.phone) || null,
      create: async ({ data }: any) => {
        const cust = { id: `cust_${dbCustomers.size + 1}`, ...data };
        dbCustomers.set(data.phone, cust);
        return cust;
      },
      update: async ({ where, data }: any) => {
        const cust = Array.from(dbCustomers.values()).find((c) => c.id === where.id);
        if (data.totalSales?.increment) cust.totalSales += data.totalSales.increment;
        if (data.totalOrders?.increment) cust.totalOrders += data.totalOrders.increment;
        if (data.lastOrderAt) cust.lastOrderAt = data.lastOrderAt;
        if (data.preferredMode !== undefined) cust.preferredMode = data.preferredMode;
        if (data.averageOrderValue !== undefined) cust.averageOrderValue = data.averageOrderValue;
        return cust;
      },
    },
    sale: {
      create: async ({ data }: any) => {
        timeline.push('db:sale:create');
        const sale = { id: `sale_${dbSales.size + 1}`, ...data };
        dbSales.set(sale.id, sale);
        return sale;
      },
      findUnique: async ({ where }: any) => dbSales.get(where.id) || null,
    },
    store: {
      findFirst: async () => null,
    },
  };

  const eventStore = new EventStore(mockPrisma);
  const eventRouter = new EventRouter(eventStore, 'memory');

  const billParser = new BillParserAgent(mockPrisma, eventRouter);
  const customerIntel = new CustomerIntelligenceAgent(mockPrisma, eventRouter);
  const replyGen = new ReplyGeneratorAgent(mockPrisma, eventRouter);
  const sender = new WhatsAppSender(mockPrisma, eventStore, 'https://graph.facebook.com/v21.0', '', '', 'http://gateway.local:2785');

  eventRouter.getQueue('bill_parser')!.process((job) => billParser.process(job));
  eventRouter.getQueue('customer_intelligence')!.process((job) => customerIntel.process(job));
  eventRouter.getQueue('reply_generator')!.process((job) => replyGen.process(job));
  eventRouter.getQueue('whatsapp_sender')!.process((job) => sender.process(job));

  const outboundCalls: any[] = [];
  const origPost = axios.post;
  (axios as any).post = async (url: string, body: any) => {
    timeline.push('http:outbound:sendText');
    outboundCalls.push({ url, body });
    return { data: { id: 'wamid.real.provider.1001', status: 'SENT' } };
  };

  try {
    const bridge = new OpenWABridge(mockPrisma, eventRouter, 'http://gateway.local:2785');
    const result = await bridge.handleWebhook({
      event: 'message',
      session: 'default',
      payload: {
        id: 'wamid.in.rahul.500',
        timestamp: Math.floor(Date.now() / 1000),
        from: '919876543210@c.us',
        to: 'shop@c.us',
        body: 'Rahul 500 chini',
        type: 'chat',
        sender: { pushname: 'Merchant' },
      },
    });

    assert.strictEqual(result.handled, true);
    assert.strictEqual(result.eventType, EventType.WHATSAPP_MESSAGE_RECEIVED);

    await flushQueue();

    assert.strictEqual(dbMessages.has('wamid.in.rahul.500'), true, 'Inbound WhatsAppMessage must be persisted');
    assert.strictEqual(dbSales.size, 1, 'Sale row must be persisted');
    const savedSale = Array.from(dbSales.values())[0];
    assert.strictEqual(savedSale.amount, 500);
    assert.strictEqual(savedSale.mode, 'UDHAAR');

    assert.strictEqual(outboundCalls.length, 1, 'Outbound confirmation must be sent via WhatsAppSender');
    assert.strictEqual(outboundCalls[0].url, 'http://gateway.local:2785/api/sendText');
    assert(outboundCalls[0].body.text.includes('500'), 'Confirmation must reference ₹500');

    // Verify ordering: inbound message + sale persisted BEFORE outbound send
    const idxInbound = timeline.indexOf('db:whatsAppMessage:INBOUND');
    const idxSale = timeline.indexOf('db:sale:create');
    const idxOutbound = timeline.indexOf('http:outbound:sendText');
    assert(idxInbound >= 0 && idxSale > idxInbound && idxOutbound > idxSale,
      `Expected INBOUND -> Sale -> Outbound ordering, got: ${timeline.join(' -> ')}`);
    console.log('   ✓ Verified ordering:', timeline.join(' -> '));

    // -----------------------------------------------------------------------
    // 2. VoiceAgent & OcrAgent send explicit retry notice on provider failure (no fake save)
    // -----------------------------------------------------------------------
    console.log('\n2️⃣ Testing VoiceAgent & OcrAgent explicit failure notices...');
    const failingStt = {
      transcribe: async () => { throw new Error('HTTP 503: STT provider not configured'); },
    };
    const failingOcr = {
      recognize: async () => { throw new Error('HTTP 503: OCR provider not configured'); },
    };
    const voiceAgent = new VoiceAgent(mockPrisma, eventRouter, failingStt);
    const ocrAgent = new OcrAgent(mockPrisma, eventRouter, failingOcr);

    const beforeOutbound = outboundCalls.length;
    await assert.rejects(
      () => voiceAgent.process({
        id: 'job_v1',
        data: {
          id: 'evt_v1',
          type: EventType.MEDIA_RECEIVED,
          source: EventSource.WHATSAPP,
          payload: { phone: '919876543210', kind: 'audio', url: 'https://cdn.example.com/v.ogg' },
          metadata: { channel: 'OPENWA', session: 'default' },
        },
      } as any),
      /503/
    );
    await flushQueue();
    assert.strictEqual(outboundCalls.length, beforeOutbound + 1, 'VoiceAgent failure must send retry notice');
    assert(outboundCalls[outboundCalls.length - 1].body.text.includes('⚠️'), 'Voice failure notice must be explicit error');

    await assert.rejects(
      () => ocrAgent.process({
        id: 'job_o1',
        data: {
          id: 'evt_o1',
          type: EventType.MEDIA_RECEIVED,
          source: EventSource.WHATSAPP,
          payload: { phone: '919876543210', kind: 'image', url: 'https://cdn.example.com/bill.jpg' },
          metadata: { channel: 'OPENWA', session: 'default' },
        },
      } as any),
      /503/
    );
    await flushQueue();
    assert.strictEqual(outboundCalls.length, beforeOutbound + 2, 'OcrAgent failure must send retry notice');
    assert(outboundCalls[outboundCalls.length - 1].body.text.includes('⚠️'), 'OCR failure notice must be explicit error');
    console.log('   ✓ VoiceAgent & OcrAgent send explicit retry notices on provider failure');

    // -----------------------------------------------------------------------
    // 3. Production fail-fast: EventStore & EventRouter reject memory fallback and throw on DB errors
    // -----------------------------------------------------------------------
    console.log('\n3️⃣ Testing EventStore & EventRouter fail-fast in production...');
    const savedEnv = {
      NODE_ENV: process.env.NODE_ENV,
      DB_MODE: process.env.DB_MODE,
      QUEUE_MODE: process.env.QUEUE_MODE,
      DATABASE_URL: process.env.DATABASE_URL,
    };

    try {
      process.env.NODE_ENV = 'production';
      process.env.DB_MODE = 'memory';
      assert.throws(() => new EventStore(mockPrisma), /DB_MODE=memory is forbidden/);

      delete process.env.DB_MODE;
      process.env.DATABASE_URL = 'postgresql://user:pass@localhost:5432/dukaanmitra';
      const failingPrisma: any = {
        event: {
          create: async () => { throw new Error('Connection refused: PostgreSQL is down'); },
        },
      };
      const prodStore = new EventStore(failingPrisma);
      await assert.rejects(
        () => prodStore.save({
          type: EventType.WHATSAPP_MESSAGE_RECEIVED,
          source: EventSource.WHATSAPP,
          payload: { phone: '919876543210', message: 'test', message_id: 'm1' },
          status: EventStatus.PENDING,
        }),
        /PostgreSQL is down/
      );

      process.env.QUEUE_MODE = 'memory';
      assert.throws(() => new EventRouter(prodStore, 'memory'), /InMemoryQueue is forbidden in production/);

      delete process.env.QUEUE_MODE;
      delete process.env.DATABASE_URL;
      assert.throws(() => new EventRouter(prodStore, ''), /EventRouter requires a valid DATABASE_URL or REDIS_URL/);
      console.log('   ✓ EventStore and EventRouter fail fast in production with zero memory fallback');
    } finally {
      process.env.NODE_ENV = savedEnv.NODE_ENV;
      process.env.DB_MODE = savedEnv.DB_MODE;
      process.env.QUEUE_MODE = savedEnv.QUEUE_MODE;
      if (savedEnv.DATABASE_URL === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = savedEnv.DATABASE_URL;
    }
  } finally {
    (axios as any).post = origPost;
    await eventRouter.close();
  }

  console.log('\n🎉 ALL OPENWA PIPELINE & PRODUCTION FAIL-FAST TESTS PASSED!\n');
}

runTests().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
