/**
 * WhatsApp Gateway Security Tests
 * Verifies:
 * 1. All 5 /api/* endpoints return HTTP 401 without valid Bearer token or X-API-Key
 * 2. Strict CORS allowlist omits Access-Control-Allow-Origin for unlisted origins
 * 3. GET /health stays accessible without leaking coreEngineWebhook or activeSessions
 * 4. Fail-closed startup when NODE_ENV=production and OPENWA_API_KEY is unset
 * 5. POST /api/simulate/inbound and POST /api/sessions/:sessionId/pair-success return 403 in production
 * 6. Authenticated requests succeed and outbound webhooks are HMAC-SHA256 signed
 */
import assert from 'assert';
import crypto from 'crypto';
import http from 'http';
import path from 'path';
import { spawnSync } from 'child_process';
import express from 'express';
import axios from 'axios';
import { createGatewayApp } from '../src/gateway';

function listen(app: express.Express): Promise<{ server: http.Server; baseUrl: string }> {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        throw new Error('Failed to bind ephemeral port');
      }
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function close(server: http.Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

async function runTests() {
  console.log('=== Running WhatsApp Gateway Security Tests ===');

  const apiKey = 'gateway-secret-key-abc123';
  const webhookSecret = 'webhook-hmac-secret-xyz789';

  // 1. Fail-closed in production when OPENWA_API_KEY is unset
  assert.throws(
    () => createGatewayApp({ nodeEnv: 'production', apiKey: '' }),
    /OPENWA_API_KEY/,
    'Expected createGatewayApp to throw when NODE_ENV=production and OPENWA_API_KEY is unset'
  );

  // Also test actual process startup fail-closed
  const gatewayEntry = path.resolve(__dirname, '../src/gateway.ts');
  const tsxBin = path.resolve(__dirname, '../node_modules/.bin/tsx');
  const spawnResult = spawnSync(tsxBin, [gatewayEntry], {
    env: { ...process.env, NODE_ENV: 'production', OPENWA_API_KEY: '' },
    encoding: 'utf8',
    timeout: 10000,
  });
  assert.notStrictEqual(
    spawnResult.status,
    0,
    'Expected gateway process to exit non-zero in production without OPENWA_API_KEY'
  );
  console.log('  PASS: Gateway fails closed at startup in production when OPENWA_API_KEY is unset');

  // 2. Mock webhook receiver to verify HMAC-SHA256 signature & that prod does not forward
  let webhookHits = 0;
  let lastSignature = '';
  let lastRawBody = '';
  const mockWebhookApp = express();
  mockWebhookApp.use(
    express.json({
      verify: (req: any, _res, buf) => {
        req.rawBody = buf;
      },
    })
  );
  mockWebhookApp.post('/whatsapp/openwa/webhook', (req: any, res) => {
    webhookHits += 1;
    lastSignature = req.header('x-openwa-signature-256') || '';
    lastRawBody = Buffer.isBuffer(req.rawBody) ? req.rawBody.toString('utf8') : '';
    res.json({ status: 'success', handled: true });
  });
  const webhookSrv = await listen(mockWebhookApp);

  // 3. Test non-production gateway with explicit CORS allowlist
  const devApp = createGatewayApp({
    nodeEnv: 'development',
    apiKey,
    webhookSecret,
    coreEngineWebhook: `${webhookSrv.baseUrl}/whatsapp/openwa/webhook`,
    allowedOrigins: ['https://dukaanmitra.in'],
  });
  const devSrv = await listen(devApp);

  try {
    // 3a. /health is accessible without auth and omits sensitive fields
    const healthRes = await axios.get(`${devSrv.baseUrl}/health`);
    assert.strictEqual(healthRes.status, 200);
    assert.strictEqual(healthRes.data.status, 'online');
    assert.strictEqual(healthRes.data.coreEngineWebhook, undefined, '/health must omit coreEngineWebhook');
    assert.strictEqual(healthRes.data.activeSessions, undefined, '/health must omit activeSessions');
    console.log('  PASS: GET /health is accessible and omits internal webhook URL and session list');

    // 3b. All 5 /api/* endpoints reject unauthenticated requests with 401
    const unauthChecks = [
      axios.get(`${devSrv.baseUrl}/api/sessions/default`, { validateStatus: () => true }),
      axios.get(`${devSrv.baseUrl}/api/default/auth/qr`, { validateStatus: () => true }),
      axios.post(`${devSrv.baseUrl}/api/sessions/default/pair-success`, {}, { validateStatus: () => true }),
      axios.post(`${devSrv.baseUrl}/api/sendText`, { chatId: '919876543210@c.us', text: 'hi' }, { validateStatus: () => true }),
      axios.post(`${devSrv.baseUrl}/api/simulate/inbound`, { body: 'catalog' }, { validateStatus: () => true }),
    ];
    const unauthResults = await Promise.all(unauthChecks);
    for (const res of unauthResults) {
      assert.strictEqual(res.status, 401, `Expected 401 on unauthenticated request, got ${res.status}`);
    }

    // Wrong key also returns 401
    const wrongKeyRes = await axios.get(`${devSrv.baseUrl}/api/sessions/default`, {
      headers: { Authorization: 'Bearer wrong-key', 'X-API-Key': 'wrong-key' },
      validateStatus: () => true,
    });
    assert.strictEqual(wrongKeyRes.status, 401, 'Expected 401 for wrong API key');
    console.log('  PASS: All 5 /api/* endpoints return HTTP 401 for missing or invalid credentials');

    // 3c. Strict CORS check: unlisted origin gets no Access-Control-Allow-Origin
    const untrustedCors = await axios.get(`${devSrv.baseUrl}/health`, {
      headers: { Origin: 'https://evil.example.com' },
      validateStatus: () => true,
    });
    assert.strictEqual(
      untrustedCors.headers['access-control-allow-origin'],
      undefined,
      'Untrusted origin must not receive Access-Control-Allow-Origin'
    );

    const trustedCors = await axios.get(`${devSrv.baseUrl}/health`, {
      headers: { Origin: 'https://dukaanmitra.in' },
      validateStatus: () => true,
    });
    assert.strictEqual(
      trustedCors.headers['access-control-allow-origin'],
      'https://dukaanmitra.in',
      'Allowlisted origin should receive matching Access-Control-Allow-Origin'
    );
    console.log('  PASS: Strict CORS allowlist blocks unlisted origins and permits allowlisted origins');

    // 3d. Authenticated requests with Bearer and X-API-Key succeed
    const statusRes = await axios.get(`${devSrv.baseUrl}/api/sessions/default`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    assert.strictEqual(statusRes.status, 200);
    assert.strictEqual(statusRes.data.id, 'default');

    const qrRes = await axios.get(`${devSrv.baseUrl}/api/default/auth/qr`, {
      headers: { 'X-API-Key': apiKey },
    });
    assert.strictEqual(qrRes.status, 200);
    assert(qrRes.data.qr.startsWith('data:image/png;base64,'));

    const sendRes = await axios.post(
      `${devSrv.baseUrl}/api/sendText`,
      { chatId: '919876543210@c.us', text: 'Namaste' },
      { headers: { Authorization: `Bearer ${apiKey}` } }
    );
    assert.strictEqual(sendRes.status, 200);
    assert.strictEqual(sendRes.data.status, 'SENT');
    console.log('  PASS: Authenticated requests succeed with Bearer token or X-API-Key');

    // 3e. Non-production simulate/inbound signs outbound webhook with HMAC-SHA256
    const simRes = await axios.post(
      `${devSrv.baseUrl}/api/simulate/inbound`,
      { body: 'catalog' },
      { headers: { Authorization: `Bearer ${apiKey}` } }
    );
    assert.strictEqual(simRes.status, 200);
    assert.strictEqual(webhookHits, 1, 'Expected webhook to be delivered');
    const expectedSig =
      'sha256=' +
      crypto.createHmac('sha256', webhookSecret).update(lastRawBody, 'utf8').digest('hex');
    assert.strictEqual(lastSignature, expectedSig, 'Expected valid HMAC-SHA256 signature header');
    console.log('  PASS: Outbound webhook payload is signed with HMAC-SHA256');
  } finally {
    await close(devSrv.server);
  }

  // 4. Test production mode guards and default empty CORS allowlist
  const prodApp = createGatewayApp({
    nodeEnv: 'production',
    apiKey,
    webhookSecret,
    coreEngineWebhook: `${webhookSrv.baseUrl}/whatsapp/openwa/webhook`,
  });
  const prodSrv = await listen(prodApp);

  try {
    const hitsBefore = webhookHits;

    // Default CORS allowlist is empty -> even dukaanmitra.in gets no ACAO unless configured
    const prodCors = await axios.get(`${prodSrv.baseUrl}/health`, {
      headers: { Origin: 'https://dukaanmitra.in' },
    });
    assert.strictEqual(
      prodCors.headers['access-control-allow-origin'],
      undefined,
      'Default CORS allowlist must deny all cross-origin access'
    );

    // Unauthenticated simulate/inbound still returns 401
    const unauthSim = await axios.post(
      `${prodSrv.baseUrl}/api/simulate/inbound`,
      { body: 'forged' },
      { validateStatus: () => true }
    );
    assert.strictEqual(unauthSim.status, 401);

    // Authenticated simulate/inbound returns 403 and does NOT forward to webhook
    const authSim = await axios.post(
      `${prodSrv.baseUrl}/api/simulate/inbound`,
      { body: 'forged' },
      { headers: { Authorization: `Bearer ${apiKey}` }, validateStatus: () => true }
    );
    assert.strictEqual(authSim.status, 403, 'Expected 403 for /api/simulate/inbound in production');
    assert.strictEqual(webhookHits, hitsBefore, 'Production simulate/inbound must not forward webhook');

    // Authenticated pair-success returns 403 in production
    const authPair = await axios.post(
      `${prodSrv.baseUrl}/api/sessions/default/pair-success`,
      { phone: '919876543210' },
      { headers: { 'X-API-Key': apiKey }, validateStatus: () => true }
    );
    assert.strictEqual(authPair.status, 403, 'Expected 403 for pair-success in production');
    console.log('  PASS: Production mode disables simulation & pair-success routes and defaults to no CORS');
  } finally {
    await close(prodSrv.server);
    await close(webhookSrv.server);
  }

  console.log('=== ALL WHATSAPP GATEWAY SECURITY TESTS PASSED! ===');
}

runTests().catch((err) => {
  console.error('GATEWAY SECURITY TEST FAILED:', err);
  process.exit(1);
});
