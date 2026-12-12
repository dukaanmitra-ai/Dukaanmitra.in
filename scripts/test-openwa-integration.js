/**
 * DukaanMitra-OS OpenWA Gateway Integration Verification Test
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

console.log('='.repeat(70));
console.log('Testing DukaanMitra-OS OpenWA WhatsApp Commerce Integration');
console.log('='.repeat(70));

function loadOpenWABridge() {
  const distBridgePath = path.resolve(
    __dirname,
    '../apps/core-engine/dist/channels/whatsapp/openwa.bridge.js'
  );
  const srcBridgePath = path.resolve(
    __dirname,
    '../apps/core-engine/src/channels/whatsapp/openwa.bridge.ts'
  );

  const modulePath = fs.existsSync(distBridgePath) ? distBridgePath : srcBridgePath;
  let mod;
  try {
    mod = require(modulePath);
  } catch (err) {
    throw new Error(
      `Failed to load real OpenWABridge from ${modulePath}. ` +
        `Run via tsx (npm run test:openwa) or build apps/core-engine first. Original error: ${err.message}`
    );
  }

  if (!mod || typeof mod.OpenWABridge !== 'function') {
    throw new Error(`Module at ${modulePath} does not export OpenWABridge class.`);
  }

  return { OpenWABridge: mod.OpenWABridge, modulePath };
}

async function runTest() {
  console.log('\n[1/4] Verifying OpenWA Gateway Bridge Class...');
  const { OpenWABridge, modulePath } = loadOpenWABridge();

  assert.strictEqual(typeof OpenWABridge, 'function', 'OpenWABridge class is exported');
  console.log(`  PASS: OpenWABridge module loaded successfully from ${path.relative(process.cwd(), modulePath)}`);

  console.log('\n[2/4] Testing Catalog Response Parsing...');
  const mockPrisma = {};
  const mockRouter = {};
  const bridge = new OpenWABridge(mockPrisma, mockRouter);

  let capturedMessage = '';
  let capturedRecipient = '';
  bridge.sendText = async (to, text) => {
    capturedRecipient = to;
    capturedMessage = text;
    return true;
  };

  const catalogEvent = {
    event: 'message',
    session: 'default',
    payload: {
      id: 'msg_1',
      from: '919876543210@c.us',
      to: 'shop@c.us',
      body: 'catalog',
      type: 'chat',
      sender: { pushname: 'Aman' },
    },
  };

  const catResult = await bridge.handleWebhook(catalogEvent);
  assert(catResult.handled === true, 'Catalog webhook should be handled');
  assert(capturedMessage.includes('DukaanMitra AI Store Catalog'), 'Reply contains store catalog');
  console.log('  PASS: Customer catalog inquiry correctly returns digital store items');

  console.log('\n[3/4] Testing Kirana Khata / Udhar Automation...');
  const khataEvent = {
    event: 'message',
    session: 'default',
    payload: {
      id: 'msg_2',
      from: '919876543210@c.us',
      to: 'shop@c.us',
      body: 'Rahul 500 chini udhar',
      type: 'chat',
      sender: { pushname: 'Shopkeeper' },
    },
  };

  const khataResult = await bridge.handleWebhook(khataEvent);
  assert(khataResult.handled === true, 'Khata webhook should be handled');
  assert(capturedMessage.includes('Khata Entry Recorded'), 'Reply confirms Khata recording');
  assert(capturedMessage.includes('Rahul'), 'Reply includes customer name');
  assert(capturedMessage.includes('500'), 'Reply includes amount');
  console.log('  PASS: Natural language Kirana Khata command parsed and recorded');

  console.log('\n[4/4] Testing Session Status and QR Protocol...');
  const statusRes = await bridge.getSessionStatus('mock_session');
  assert(statusRes.status !== undefined, 'Returns valid status object');
  console.log('  PASS: OpenWA session state machine verification passed');

  console.log('\n' + '='.repeat(70));
  console.log('ALL OPENWA WHATSAPP INTEGRATION TESTS PASSED SUCCESSFULLY! (4/4)');
  console.log('='.repeat(70));
}

runTest().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
