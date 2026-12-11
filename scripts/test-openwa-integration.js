/**
 * DukaanMitra-OS OpenWA Gateway Integration Verification Test
 * Verifies the real compiled OpenWABridge persists inbound WhatsAppMessage rows,
 * deduplicates by messageId, routes WHATSAPP_MESSAGE_RECEIVED / MEDIA_RECEIVED
 * through EventRouter, and never sends fake confirmations.
 */

const assert = require('assert');
const path = require('path');

console.log('='.repeat(70));
console.log('Testing DukaanMitra-OS OpenWA WhatsApp Commerce Integration');
console.log('='.repeat(70));

async function runTest() {
  console.log('\n[1/4] Loading compiled OpenWABridge...');
  const bridgePath = path.resolve(__dirname, '../apps/core-engine/dist/channels/whatsapp/openwa.bridge.js');
  const { OpenWABridge } = require(bridgePath);
  assert(OpenWABridge, 'OpenWABridge class must be exported');
  console.log('  PASS: Compiled OpenWABridge module loaded');

  const storedMessages = new Map();
  const routedEvents = [];

  const mockPrisma = {
    whatsAppMessage: {
      findUnique: async ({ where }) => storedMessages.get(where.messageId) || null,
      create: async ({ data }) => {
        storedMessages.set(data.messageId, data);
        return data;
      },
    },
  };

  const mockRouter = {
    route: async (event) => {
      routedEvents.push(event);
    },
  };

  const bridge = new OpenWABridge(mockPrisma, mockRouter, 'http://127.0.0.1:2785');

  let directRepliesSent = 0;
  bridge.sendText = async () => {
    directRepliesSent += 1;
    return { id: 'wamid.test.1', status: 'SENT' };
  };

  console.log('\n[2/4] Testing Khata text persistence & WHATSAPP_MESSAGE_RECEIVED dispatch...');
  const khataEvent = {
    event: 'message',
    session: 'default',
    payload: {
      id: 'wamid.inbound.khata.1',
      from: '919876543210@c.us',
      to: 'shop@c.us',
      body: 'Rahul 500 chini',
      type: 'chat',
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

  console.log('\n[3/4] Testing messageId deduplication...');
  const dupResult = await bridge.handleWebhook(khataEvent);
  assert.strictEqual(dupResult.handled, false, 'Duplicate messageId must not be re-handled');
  assert.strictEqual(dupResult.deduplicated, true, 'Duplicate response must indicate deduplicated=true');
  assert.strictEqual(routedEvents.length, 1, 'Duplicate must not emit another event');
  console.log('  PASS: Duplicate messageId rejected cleanly');

  console.log('\n[4/4] Testing Voice & Image MEDIA_RECEIVED dispatch...');
  const voiceResult = await bridge.handleWebhook({
    event: 'message',
    session: 'default',
    payload: {
      id: 'wamid.inbound.voice.1',
      from: '919876543210@c.us',
      to: 'shop@c.us',
      body: '',
      type: 'voice',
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
      from: '919876543210@c.us',
      to: 'shop@c.us',
      body: '',
      type: 'image',
      hasMedia: true,
      mediaUrl: 'https://cdn.example.com/bill.jpg',
    },
  });
  assert.strictEqual(imageResult.handled, true);
  assert.strictEqual(imageResult.eventType, 'MEDIA_RECEIVED');
  assert.strictEqual(routedEvents[2].type, 'MEDIA_RECEIVED');
  assert.strictEqual(routedEvents[2].payload.kind, 'image');
  console.log('  PASS: Voice and image media persisted and dispatched as MEDIA_RECEIVED');

  console.log('\n' + '='.repeat(70));
  console.log('ALL OPENWA WHATSAPP INTEGRATION TESTS PASSED SUCCESSFULLY! (4/4)');
  console.log('='.repeat(70));
}

runTest().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
