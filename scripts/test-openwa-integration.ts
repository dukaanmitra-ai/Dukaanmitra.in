/**
 * DukaanMitra-OS OpenWA Gateway Integration Verification Test
 * Verifies the real OpenWABridge persists inbound WhatsAppMessage rows,
 * deduplicates by messageId, routes WHATSAPP_MESSAGE_RECEIVED / MEDIA_RECEIVED
 * through EventRouter, validates session IDs, and never sends fake confirmations.
 */

import assert from 'assert';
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

  const storedMessages = new Map<string, any>();
  const routedEvents: any[] = [];

  const mockPrisma = {
    whatsAppMessage: {
      findUnique: async ({ where }: any) => storedMessages.get(where.messageId) || null,
      create: async ({ data }: any) => {
        storedMessages.set(data.messageId, data);
        return data;
      },
    },
  } as any;

  const mockRouter = {
    route: async (event: any) => {
      routedEvents.push(event);
      return event;
    },
  } as any;

  // Point to an unreachable local port so local services on 2785 cannot cause flaky results
  const bridge = new OpenWABridge(mockPrisma, mockRouter, 'http://127.0.0.1:1');

  let directRepliesSent = 0;
  bridge.sendText = async (): Promise<{ id: string; status: string }> => {
    directRepliesSent += 1;
    return { id: 'wamid.test.1', status: 'SENT' };
  };

  console.log('\n[2/4] Testing Khata text persistence & WHATSAPP_MESSAGE_RECEIVED dispatch...');
  const khataEvent = {
    event: 'message',
    session: 'default',
    payload: {
      id: 'wamid.inbound.khata.1',
      timestamp: Date.now(),
      from: '919876543210@c.us',
      to: 'shop@c.us',
      body: 'Rahul 500 chini',
      type: 'chat' as const,
      sender: { pushname: 'Shopkeeper' },
    },
  };

  const khataResult = await bridge.handleWebhook(khataEvent);
  assert.strictEqual(khataResult.handled, true, 'Khata webhook should be handled');
  assert.strictEqual(khataResult.eventType, 'WHATSAPP_MESSAGE_RECEIVED');
  assert.strictEqual(storedMessages.has('wamid.inbound.khata.1'), true, 'Inbound WhatsAppMessage must be persisted');
  assert.strictEqual(routedEvents.length, 1, 'Exactly one event should be routed');
  assert.strictEqual(routedEvents[0].type, 'WHATSAPP_MESSAGE_RECEIVED');
  assert.strictEqual(routedEvents[0].payload.message, 'Rahul 500 chini');
  assert.strictEqual(directRepliesSent, 0, 'Bridge must not send fake confirmation replies directly');
  console.log('  PASS: Inbound Khata text persisted and routed without fake confirmation');

  console.log('\n[3/4] Testing messageId deduplication & Voice/Image MEDIA_RECEIVED dispatch...');
  const dupResult = await bridge.handleWebhook(khataEvent);
  assert.strictEqual(dupResult.handled, false, 'Duplicate messageId must not be re-handled');
  assert.strictEqual(dupResult.deduplicated, true, 'Duplicate response must indicate deduplicated=true');
  assert.strictEqual(routedEvents.length, 1, 'Duplicate must not emit another event');

  const voiceResult = await bridge.handleWebhook({
    event: 'message',
    session: 'default',
    payload: {
      id: 'wamid.inbound.voice.1',
      timestamp: Date.now(),
      from: '919876543210@c.us',
      to: 'shop@c.us',
      body: '',
      type: 'voice' as const,
      hasMedia: true,
      mediaUrl: 'https://cdn.example.com/voice.ogg',
    },
  });
  assert.strictEqual(voiceResult.handled, true);
  assert.strictEqual(voiceResult.eventType, 'MEDIA_RECEIVED');
  assert.strictEqual(routedEvents[1].type, 'MEDIA_RECEIVED');
  assert.strictEqual(routedEvents[1].payload.kind, 'audio');

  const imageResult = await bridge.handleWebhook({
    event: 'message',
    session: 'default',
    payload: {
      id: 'wamid.inbound.image.1',
      timestamp: Date.now(),
      from: '919876543210@c.us',
      to: 'shop@c.us',
      body: '',
      type: 'image' as const,
      hasMedia: true,
      mediaUrl: 'https://cdn.example.com/bill.jpg',
    },
  });
  assert.strictEqual(imageResult.handled, true);
  assert.strictEqual(imageResult.eventType, 'MEDIA_RECEIVED');
  assert.strictEqual(routedEvents[2].type, 'MEDIA_RECEIVED');
  assert.strictEqual(routedEvents[2].payload.kind, 'image');
  console.log('  PASS: Deduplication and voice/image MEDIA_RECEIVED dispatch passed');

  console.log('\n[4/4] Testing Session Status Protocol...');
  const statusRes = await bridge.getSessionStatus('mock_session');
  assert(
    VALID_SESSION_STATUSES.has(statusRes.status),
    `Returns valid session status, received: ${statusRes.status}`
  );
  assert.strictEqual(
    statusRes.status,
    'FAILED',
    'Unreachable OpenWA endpoint returns FAILED status with error details'
  );
  console.log('  PASS: OpenWA session state machine verification passed');

  console.log('\n' + '='.repeat(70));
  console.log('ALL OPENWA WHATSAPP INTEGRATION TESTS PASSED SUCCESSFULLY! (4/4)');
  console.log('='.repeat(70));
}

runTest().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
