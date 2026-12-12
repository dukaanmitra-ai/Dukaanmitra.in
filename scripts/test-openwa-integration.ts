/**
 * DukaanMitra-OS OpenWA Gateway Integration Verification Test
 */

import assert from 'assert';
import http from 'http';
import { OpenWABridge } from '../apps/core-engine/src/channels/whatsapp/openwa.bridge';

console.log('='.repeat(70));
console.log('Testing DukaanMitra-OS OpenWA WhatsApp Commerce Integration');
console.log('='.repeat(70));

const VALID_SESSION_STATUSES = new Set([
  'CONNECTED',
  'SCAN_QR_CODE',
  'STARTING',
  'STOPPED',
  'FAILED',
]);

async function runTest(): Promise<void> {
  console.log('\n[1/4] Verifying OpenWA Gateway Bridge Class...');
  assert(typeof OpenWABridge === 'function', 'OpenWABridge class is exported');
  console.log('  PASS: Real OpenWABridge module loaded successfully');

  // Local ephemeral stub for canonical ai-services /api/v1/ai/khata/parse
  const aiServer = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/api/v1/ai/khata/parse') {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            intent: 'UDHAAR_ENTRY',
            entry_type: 'debit',
            customer_name: 'Rahul',
            phone: null,
            amount: 500,
            items: ['chini udhar'],
            mode: 'UDHAAR',
            confidence: 0.92,
            requires_approval: true,
          })
        );
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => aiServer.listen(0, '127.0.0.1', resolve));
  const aiPort = (aiServer.address() as { port: number }).port;

  try {
    console.log('\n[2/4] Testing Catalog Response Parsing...');
    const persistedMessages = new Map<string, any>();
    const routedEvents: any[] = [];
    const mockPrisma = {
      whatsAppMessage: {
        findUnique: async ({ where }: any) => persistedMessages.get(where.messageId) ?? null,
        create: async ({ data }: any) => {
          const row = { id: `wa_${persistedMessages.size + 1}`, ...data };
          persistedMessages.set(data.messageId, row);
          return row;
        },
      },
      store: {
        findFirst: async ({ where }: any) => {
          const candidates: string[] = where?.phone?.in ?? [where?.phone];
          if (candidates.includes('919876543210') || candidates.includes('+919876543210')) {
            return { id: 'store_openwa_1', name: 'DukaanMitra Kirana', phone: '+919876543210' };
          }
          return null;
        },
      },
      product: {
        findMany: async ({ where }: any) => {
          if (where?.storeId !== 'store_openwa_1') return [];
          return [
            {
              id: 'prod_1',
              storeId: 'store_openwa_1',
              sku: 'MILK-500',
              name: 'Amul Taza Milk',
              unit: '500ml',
              sellPrice: 27,
              currentStock: 24,
              isService: false,
              isActive: true,
            },
            {
              id: 'prod_2',
              storeId: 'store_openwa_1',
              sku: 'ATTA-5KG',
              name: 'Aashirvaad Atta',
              unit: '5kg',
              sellPrice: 240,
              currentStock: 10,
              isService: false,
              isActive: true,
            },
          ];
        },
      },
    } as any;
    const mockRouter = {
      route: async (evt: any) => {
        routedEvents.push(evt);
        return evt;
      },
    } as any;
    // Point OpenWA gateway to an unreachable local port so local services on 2785 cannot cause flaky results
    const bridge = new OpenWABridge(
      mockPrisma,
      mockRouter,
      'http://127.0.0.1:1',
      `http://127.0.0.1:${aiPort}`
    );

    let capturedMessage = '';
    let capturedRecipient = '';
    bridge.sendText = async (to: string, text: string): Promise<boolean> => {
      capturedRecipient = to;
      capturedMessage = text;
      return true;
    };

    const catalogEvent = {
      event: 'message',
      session: 'default',
      payload: {
        id: 'msg_1',
        timestamp: Date.now(),
        from: '919876543210@c.us',
        to: 'shop@c.us',
        body: 'catalog',
        type: 'chat' as const,
        sender: { pushname: 'Aman' },
      },
    };

    const catResult = await bridge.handleWebhook(catalogEvent);
    assert.strictEqual(catResult.handled, true, 'Catalog webhook should be handled');
    assert.strictEqual(capturedRecipient, '919876543210', 'Catalog reply targets sender phone');
    assert.strictEqual(catResult.reply, capturedMessage, 'Catalog webhook returns sent reply');
    assert(
      capturedMessage.includes('DukaanMitra Kirana — Store Catalog'),
      'Reply contains live store catalog header'
    );
    assert(
      capturedMessage.includes('Amul Taza Milk'),
      'Reply includes live Prisma store catalog items'
    );
    assert.strictEqual(persistedMessages.size, 1, 'Inbound catalog message persisted in Prisma');
    console.log('  PASS: Customer catalog inquiry correctly returns live Prisma store items');

    console.log('\n[3/4] Testing Kirana Khata / Udhar Automation...');
    const khataEvent = {
      event: 'message',
      session: 'default',
      payload: {
        id: 'msg_2',
        timestamp: Date.now(),
        from: '919876543210@c.us',
        to: 'shop@c.us',
        body: 'Rahul 500 chini udhar',
        type: 'chat' as const,
        sender: { pushname: 'Shopkeeper' },
      },
    };

    const khataResult = await bridge.handleWebhook(khataEvent);
    assert.strictEqual(khataResult.handled, true, 'Khata webhook should be handled');
    assert.strictEqual(routedEvents.length, 1, 'Khata entry must be routed to EventRouter before reply');
    assert.strictEqual(capturedRecipient, '919876543210', 'Khata reply targets sender phone');
    assert.strictEqual(khataResult.reply, capturedMessage, 'Khata webhook returns sent reply');
    assert(capturedMessage.includes('Khata Entry Recorded'), 'Reply confirms Khata recording');
    assert(capturedMessage.includes('Rahul'), 'Reply includes customer name');
    assert(capturedMessage.includes('₹500'), 'Reply includes formatted amount');
    assert(capturedMessage.includes('chini udhar'), 'Reply includes note text');
    console.log('  PASS: Natural language Kirana Khata command parsed and recorded');

    console.log('\n[4/4] Testing Session Status and QR Protocol...');
    const statusRes = await bridge.getSessionStatus('mock_session');
    assert(
      VALID_SESSION_STATUSES.has(statusRes.status),
      `Returns valid session status, received: ${statusRes.status}`
    );
    assert.strictEqual(
      statusRes.status,
      'STOPPED',
      'Unreachable OpenWA endpoint falls back to STOPPED status'
    );
    console.log('  PASS: OpenWA session state machine verification passed');

    console.log('\n' + '='.repeat(70));
    console.log('ALL OPENWA WHATSAPP INTEGRATION TESTS PASSED SUCCESSFULLY! (4/4)');
    console.log('='.repeat(70));
  } finally {
    await new Promise<void>((resolve) => aiServer.close(() => resolve()));
  }
}

runTest().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
