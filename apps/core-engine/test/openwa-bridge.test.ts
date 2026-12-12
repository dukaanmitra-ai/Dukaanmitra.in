import assert from 'assert';
import http from 'http';
import { OpenWABridge } from '../src/channels/whatsapp/openwa.bridge';
import { EventRouter } from '../src/core/events/event-router';
import { EventStore } from '../src/core/events/event-store';
import { EventType } from '../src/core/events/types';

function createMockPrisma(options: {
  stores?: Array<{ id: string; name: string; phone: string }>;
  products?: Array<{
    id: string;
    storeId: string;
    sku: string;
    name: string;
    unit: string;
    category?: string;
    sellPrice: number;
    currentStock: number;
    isService: boolean;
    isActive: boolean;
  }>;
} = {}) {
  const messagesById = new Map<string, any>();
  const stores = options.stores ?? [];
  const products = options.products ?? [];
  let productFindManyCalls = 0;

  const prisma: any = {
    _messages: messagesById,
    getProductFindManyCalls: () => productFindManyCalls,
    whatsAppMessage: {
      findUnique: async ({ where }: any) => messagesById.get(where.messageId) ?? null,
      create: async ({ data }: any) => {
        if (messagesById.has(data.messageId)) {
          const err: any = new Error('Unique constraint failed');
          err.code = 'P2002';
          throw err;
        }
        const row = { id: `wa_${messagesById.size + 1}`, ...data };
        messagesById.set(data.messageId, row);
        return row;
      },
    },
    store: {
      findFirst: async ({ where }: any) => {
        if (where?.phone?.in) {
          return stores.find((s) => where.phone.in.includes(s.phone)) ?? null;
        }
        return stores.find((s) => s.phone === where?.phone) ?? null;
      },
    },
    product: {
      findMany: async ({ where }: any) => {
        productFindManyCalls += 1;
        return products.filter(
          (p) =>
            p.storeId === where?.storeId &&
            (where?.isActive === undefined || p.isActive === where.isActive)
        );
      },
    },
  };

  return prisma;
}

async function runTests(): Promise<void> {
  console.log('🧪 Starting OpenWABridge Unit Test Suite...\n');

  // Spin up a local mock HTTP server to simulate AI Services & media downloads
  let aiCommandMode: 'ok' | 'order' | 'error500' | 'timeout' = 'ok';
  let uploadMode: 'ok' | 'error500' = 'ok';
  let lastAiCommandRequest: { url?: string; body?: any } | null = null;
  let lastUploadRequest: { url?: string; contentType?: string; bodyLength: number } | null = null;

  const mockServer = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks);

      if (req.method === 'POST' && req.url === '/api/v1/ai/command') {
        lastAiCommandRequest = {
          url: req.url,
          body: JSON.parse(rawBody.toString('utf8') || '{}'),
        };

        if (aiCommandMode === 'error500') {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ detail: 'Internal AI error' }));
          return;
        }
        if (aiCommandMode === 'timeout') {
          setTimeout(() => {
            if (!res.writableEnded) {
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ reply: 'too late' }));
            }
          }, 400);
          return;
        }
        if (aiCommandMode === 'order') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              action: 'CREATE_ORDER',
              items: [{ name: 'Toor Dal 1kg', quantity: 2, price: 140 }],
              total: 280,
            })
          );
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ reply: 'Aaj ka low stock: Sugar (2 kg baaki).' }));
        return;
      }

      if (req.method === 'GET' && req.url === '/media/bill-1.jpg') {
        res.writeHead(200, { 'Content-Type': 'image/jpeg' });
        res.end(Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
        return;
      }

      if (req.method === 'POST' && req.url === '/api/uploads') {
        lastUploadRequest = {
          url: req.url,
          contentType: req.headers['content-type'],
          bodyLength: rawBody.length,
        };
        if (uploadMode === 'error500') {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ detail: 'OCR service failure' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            filename: 'openwa-bill.jpg',
            stored_name: 'uuid.jpg',
            extracted_text: 'Atta 5kg 1 x 250 = 250\nTotal: 250',
          })
        );
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ detail: 'Not found' }));
    });
  });

  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', () => resolve()));
  const { port } = mockServer.address() as { port: number };
  const mockAiUrl = `http://127.0.0.1:${port}`;

  try {
    // ─────────────────────────────────────────────────────────────────────────
    // 1. Message persistence & deduplication
    // ─────────────────────────────────────────────────────────────────────────
    const prisma1 = createMockPrisma({
      stores: [{ id: 'store_1', name: 'Sharma Kirana', phone: '+919876543210' }],
      products: [
        {
          id: 'p1',
          storeId: 'store_1',
          sku: 'DAL-1KG',
          name: 'Toor Dal',
          unit: 'kg',
          category: 'Pulses',
          sellPrice: 145,
          currentStock: 18,
          isService: false,
          isActive: true,
        },
        {
          id: 'p2',
          storeId: 'store_1',
          sku: 'OIL-1L',
          name: 'Saffola Gold Oil',
          unit: 'L',
          category: 'Oils',
          sellPrice: 190,
          currentStock: 9,
          isService: false,
          isActive: true,
        },
      ],
    });
    const routed1: any[] = [];
    const mockRouter1: any = {
      route: async (ev: any) => {
        routed1.push(ev);
        return ev;
      },
    };
    const sent1: Array<{ to: string; text: string }> = [];
    const bridge1 = new OpenWABridge(prisma1, mockRouter1, 'http://127.0.0.1:1', mockAiUrl, 'default', {
      aiTimeoutMs: 150,
    });
    bridge1.sendText = async (to, text) => {
      sent1.push({ to, text });
      return true;
    };

    const catalogPayload = {
      event: 'message',
      session: 'default',
      payload: {
        id: 'wamid_cat_001',
        timestamp: Date.now(),
        from: '919876543210@c.us',
        to: 'shop@c.us',
        body: 'catalog',
        type: 'chat' as const,
        sender: { pushname: 'Rohan' },
      },
    };

    const firstRes = await bridge1.handleWebhook(catalogPayload);
    assert.strictEqual(firstRes.handled, true, 'First catalog webhook must be handled');
    assert.strictEqual(prisma1._messages.size, 1, 'Inbound WhatsAppMessage must be persisted');
    assert.strictEqual(sent1.length, 1, 'First webhook must send one reply');

    // Duplicate delivery of the exact same messageId
    const dupRes = await bridge1.handleWebhook(catalogPayload);
    assert.strictEqual(dupRes.handled, false, 'Duplicate webhook must not be re-handled');
    assert.strictEqual(dupRes.duplicate, true, 'Duplicate webhook must be flagged as duplicate');
    assert.strictEqual(prisma1._messages.size, 1, 'Duplicate webhook must not create a second DB row');
    assert.strictEqual(sent1.length, 1, 'Duplicate webhook must not send a second reply');
    console.log('✓ 1. Inbound OpenWA message persistence & deduplication verified');

    // ─────────────────────────────────────────────────────────────────────────
    // 2. Live Prisma catalog formatting & missing Store setup prompt
    // ─────────────────────────────────────────────────────────────────────────
    assert(firstRes.reply?.includes('Sharma Kirana'), 'Catalog reply must include live store name');
    assert(firstRes.reply?.includes('Toor Dal'), 'Catalog reply must include live Prisma product 1');
    assert(firstRes.reply?.includes('₹145'), 'Catalog reply must include live sellPrice');
    assert(firstRes.reply?.includes('Saffola Gold Oil'), 'Catalog reply must include live Prisma product 2');
    assert(!firstRes.reply?.includes('Amul Taza Milk'), 'Catalog reply must not return hardcoded stub items');

    // Sender phone with no Store record
    const unlinkedRes = await bridge1.handleWebhook({
      event: 'message',
      session: 'default',
      payload: {
        id: 'wamid_cat_unlinked',
        timestamp: Date.now(),
        from: '910000009999@c.us',
        to: 'shop@c.us',
        body: 'catalog',
        type: 'chat' as const,
        sender: { pushname: 'New Merchant' },
      },
    });
    assert.strictEqual(unlinkedRes.handled, true);
    assert(
      unlinkedRes.reply?.includes('Store Setup Required'),
      'Unlinked phone must receive store setup prompt'
    );
    assert.strictEqual(
      prisma1.getProductFindManyCalls(),
      1,
      'Unlinked phone must not query Prisma products'
    );
    console.log('✓ 2. Live Prisma catalog formatting and unlinked-store setup prompt verified');

    // ─────────────────────────────────────────────────────────────────────────
    // 3. Khata EventRouter writes (low-value UDHAAR & JAMA) + high-value confirmation slip
    // ─────────────────────────────────────────────────────────────────────────
    const lowUdhaarRes = await bridge1.handleWebhook({
      event: 'message',
      session: 'default',
      payload: {
        id: 'wamid_khata_low',
        timestamp: Date.now(),
        from: '919876543210@c.us',
        to: 'shop@c.us',
        body: 'Ramesh ko 200 ka atta udhaar diya',
        type: 'chat' as const,
      },
    });
    assert.strictEqual(lowUdhaarRes.handled, true);
    assert.strictEqual(routed1.length, 1, 'Low-value udhaar must route BILL_PARSED');
    assert.strictEqual(routed1[0].type, EventType.BILL_PARSED);
    assert.strictEqual(routed1[0].payload.intent, 'UDHAAR_ENTRY');
    assert.strictEqual(routed1[0].payload.amount, 200);
    assert.strictEqual(routed1[0].payload.requiresConfirmation, false);
    assert.strictEqual(routed1[0].payload.originalMessageId, 'wamid_khata_low');

    // High-value udhaar (>= 500) must send confirmation slip instead of faking confirmation
    const highUdhaarRes = await bridge1.handleWebhook({
      event: 'message',
      session: 'default',
      payload: {
        id: 'wamid_khata_high',
        timestamp: Date.now(),
        from: '919876543210@c.us',
        to: 'shop@c.us',
        body: 'Rahul 500 chini udhar',
        type: 'chat' as const,
      },
    });
    assert.strictEqual(highUdhaarRes.handled, true);
    assert.strictEqual(routed1.length, 2, 'High-value udhaar must route BILL_PARSED with requiresConfirmation=true');
    assert.strictEqual(routed1[1].type, EventType.BILL_PARSED);
    assert.strictEqual(routed1[1].payload.intent, 'UDHAAR_ENTRY');
    assert.strictEqual(routed1[1].payload.amount, 500);
    assert.strictEqual(routed1[1].payload.requiresConfirmation, true);
    assert(
      highUdhaarRes.reply?.includes('PUSHTI KIJIYE'),
      'High-value udhaar must return WhatsAppMunimService confirmation slip'
    );
    assert(highUdhaarRes.reply?.includes('HAAN'), 'Confirmation slip must include HAAN prompt');
    assert(
      !highUdhaarRes.reply?.includes('Khata Entry Recorded'),
      'High-value udhaar must not fake immediate confirmation'
    );

    // Confirmation reply "HAAN" routes WHATSAPP_MESSAGE_RECEIVED
    const confirmReplyRes = await bridge1.handleWebhook({
      event: 'message',
      session: 'default',
      payload: {
        id: 'wamid_confirm_haan',
        timestamp: Date.now(),
        from: '919876543210@c.us',
        to: 'shop@c.us',
        body: 'HAAN',
        type: 'chat' as const,
      },
    });
    assert.strictEqual(confirmReplyRes.handled, true);
    assert.strictEqual(routed1.length, 3);
    assert.strictEqual(routed1[2].type, EventType.WHATSAPP_MESSAGE_RECEIVED);
    assert.strictEqual(routed1[2].payload.message, 'HAAN');
    console.log('✓ 3. Khata EventRouter writes and high-value confirmation slips verified');

    // ─────────────────────────────────────────────────────────────────────────
    // 4. Audio voice_agent routing through real EventRouter + sttConfigured=false edge case
    // ─────────────────────────────────────────────────────────────────────────
    const realRouter = new EventRouter(new EventStore(undefined, { allowMemory: true }), 'memory');
    const voiceJobs: any[] = [];
    realRouter.getQueue('voice_agent')?.process(async (job) => {
      voiceJobs.push(job.data);
    });

    const prismaVoice = createMockPrisma({
      stores: [{ id: 'store_v1', name: 'Voice Store', phone: '919876543210' }],
    });
    const voiceBridgeNoStt = new OpenWABridge(
      prismaVoice,
      realRouter,
      'http://127.0.0.1:1',
      mockAiUrl,
      'default',
      { sttConfigured: false, ocrConfigured: false }
    );
    voiceBridgeNoStt.sendText = async () => true;

    const voiceRes = await voiceBridgeNoStt.handleWebhook({
      event: 'message',
      session: 'default',
      payload: {
        id: 'wamid_voice_001',
        timestamp: Date.now(),
        from: '919876543210@c.us',
        to: 'shop@c.us',
        body: '',
        type: 'voice' as const,
        hasMedia: true,
        mediaUrl: `${mockAiUrl}/media/note-1.ogg`,
      },
    });

    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => setImmediate(resolve));
    }

    assert.strictEqual(voiceRes.handled, true);
    assert.strictEqual(voiceJobs.length, 1, 'Voice note must enqueue a job on voice_agent queue');
    assert.strictEqual(voiceJobs[0].type, EventType.MEDIA_RECEIVED);
    assert.strictEqual(voiceJobs[0].payload.kind, 'audio');
    assert.strictEqual(voiceJobs[0].payload.storeId, 'store_v1');
    assert(
      voiceRes.reply?.toLowerCase().includes('unavailable') || voiceRes.reply?.toLowerCase().includes('queue'),
      'When sttProvider is null, reply must inform user voice processing is queued/unavailable'
    );
    assert(
      !voiceRes.reply?.includes('voice order record ho gaya'),
      'Voice handler must never send fake order confirmation'
    );

    // Image with ocrConfigured=false must route MEDIA_RECEIVED and inform user honestly
    const ocrJobs: any[] = [];
    realRouter.getQueue('ocr_agent')?.process(async (job) => {
      ocrJobs.push(job.data);
    });
    const imgNoOcrRes = await voiceBridgeNoStt.handleWebhook({
      event: 'message',
      session: 'default',
      payload: {
        id: 'wamid_img_no_ocr',
        timestamp: Date.now(),
        from: '919876543210@c.us',
        to: 'shop@c.us',
        body: '',
        type: 'image' as const,
        hasMedia: true,
        mediaUrl: `${mockAiUrl}/media/bill-1.jpg`,
      },
    });
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.strictEqual(imgNoOcrRes.handled, true);
    assert.strictEqual(ocrJobs.length, 1, 'Bill photo must enqueue MEDIA_RECEIVED on ocr_agent');
    assert.strictEqual(ocrJobs[0].payload.kind, 'image');
    assert(
      imgNoOcrRes.reply?.toLowerCase().includes('unavailable') || imgNoOcrRes.reply?.toLowerCase().includes('queue'),
      'When ocrProvider is null, reply must inform user photo OCR is queued/unavailable'
    );
    assert(
      !imgNoOcrRes.reply?.includes('merchant ledger me add ho gaya'),
      'Image handler must never fake ledger update'
    );
    await realRouter.close();
    console.log('✓ 4. Audio voice_agent routing and null STT/OCR honest replies verified');

    // ─────────────────────────────────────────────────────────────────────────
    // 5. Bill upload to POST /api/uploads (success & HTTP 500 error)
    // ─────────────────────────────────────────────────────────────────────────
    const prismaUpload = createMockPrisma({
      stores: [{ id: 'store_u1', name: 'Upload Store', phone: '919876543210' }],
    });
    const uploadRouted: any[] = [];
    const uploadBridge = new OpenWABridge(
      prismaUpload,
      { route: async (ev: any) => { uploadRouted.push(ev); return ev; } } as any,
      'http://127.0.0.1:1',
      mockAiUrl,
      'default',
      { ocrConfigured: true, ocrViaAiServices: true, aiTimeoutMs: 500 }
    );
    uploadBridge.sendText = async () => true;

    uploadMode = 'ok';
    lastUploadRequest = null;
    const uploadOkRes = await uploadBridge.handleWebhook({
      event: 'message',
      session: 'default',
      payload: {
        id: 'wamid_img_upload_ok',
        timestamp: Date.now(),
        from: '919876543210@c.us',
        to: 'shop@c.us',
        body: '',
        type: 'image' as const,
        hasMedia: true,
        mediaUrl: `${mockAiUrl}/media/bill-1.jpg`,
      },
    });
    assert.strictEqual(uploadOkRes.handled, true);
    assert.strictEqual(uploadRouted.length, 1);
    assert.strictEqual(uploadRouted[0].type, EventType.MEDIA_RECEIVED);
    assert.strictEqual(lastUploadRequest?.url, '/api/uploads', 'Bill photo upload must target POST /api/uploads');
    assert(uploadOkRes.reply?.includes('Atta 5kg'), 'Upload reply must include extracted text');
    assert(uploadOkRes.reply?.includes('Review Required'), 'Upload reply must note review required');

    uploadMode = 'error500';
    const uploadErrRes = await uploadBridge.handleWebhook({
      event: 'message',
      session: 'default',
      payload: {
        id: 'wamid_img_upload_500',
        timestamp: Date.now(),
        from: '919876543210@c.us',
        to: 'shop@c.us',
        body: '',
        type: 'image' as const,
        hasMedia: true,
        mediaUrl: `${mockAiUrl}/media/bill-1.jpg`,
      },
    });
    assert.strictEqual(uploadErrRes.handled, true);
    assert(uploadErrRes.reply?.includes('dobara koshish'), 'HTTP 500 upload failure must return honest retry reply');
    console.log('✓ 5. Bill photo POST /api/uploads integration and error handling verified');

    // ─────────────────────────────────────────────────────────────────────────
    // 6. Natural language POST /api/v1/ai/command (success, 500, timeout)
    // ─────────────────────────────────────────────────────────────────────────
    aiCommandMode = 'ok';
    lastAiCommandRequest = null;
    const aiOkRes = await bridge1.handleWebhook({
      event: 'message',
      session: 'default',
      payload: {
        id: 'wamid_ai_ok',
        timestamp: Date.now(),
        from: '919876543210@c.us',
        to: 'shop@c.us',
        body: 'low stock batao',
        type: 'chat' as const,
      },
    });
    assert.strictEqual(aiOkRes.handled, true);
    assert.strictEqual(lastAiCommandRequest?.url, '/api/v1/ai/command', 'NLP call must target POST /api/v1/ai/command');
    assert.strictEqual(lastAiCommandRequest?.body?.message, 'low stock batao');
    assert.strictEqual(lastAiCommandRequest?.body?.shopId, 'store_1');
    assert.strictEqual(aiOkRes.reply, 'Aaj ka low stock: Sugar (2 kg baaki).');

    // HTTP 500 from AI Services -> honest retry reply
    aiCommandMode = 'error500';
    const ai500Res = await bridge1.handleWebhook({
      event: 'message',
      session: 'default',
      payload: {
        id: 'wamid_ai_500',
        timestamp: Date.now(),
        from: '919876543210@c.us',
        to: 'shop@c.us',
        body: 'mujhe sugar ka rate batao',
        type: 'chat' as const,
      },
    });
    assert.strictEqual(ai500Res.handled, true);
    assert(ai500Res.reply?.includes('dobara koshish'), 'AI 500 must return honest retry reply');

    // Timeout from AI Services -> honest retry reply
    aiCommandMode = 'timeout';
    const aiTimeoutRes = await bridge1.handleWebhook({
      event: 'message',
      session: 'default',
      payload: {
        id: 'wamid_ai_timeout',
        timestamp: Date.now(),
        from: '919876543210@c.us',
        to: 'shop@c.us',
        body: 'kitna stock bacha hai',
        type: 'chat' as const,
      },
    });
    assert.strictEqual(aiTimeoutRes.handled, true);
    assert(aiTimeoutRes.reply?.includes('dobara koshish'), 'AI timeout must return honest retry reply');
    console.log('✓ 6. POST /api/v1/ai/command and honest 500/timeout error replies verified');

    console.log('\n🎉 ALL OPENWA BRIDGE UNIT TESTS PASSED 100%!');
  } finally {
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
  }
}

runTests().catch((err) => {
  console.error('❌ OpenWABridge test suite failed:', err);
  process.exit(1);
});
