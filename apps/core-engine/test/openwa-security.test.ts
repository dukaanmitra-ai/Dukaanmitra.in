/**
 * Core Engine OpenWA Security Tests
 * Verifies:
 * 1. OpenWABridge sends OPENWA_API_KEY headers on session status, QR fetch, and sendText
 * 2. POST /whatsapp/openwa/webhook enforces HMAC-SHA256 signature verification with timingSafeEqual
 */
import assert from 'assert';
import crypto from 'crypto';
import http from 'http';
import express from 'express';
import axios from 'axios';
import { OpenWABridge } from '../src/channels/whatsapp/openwa.bridge';
import { createWhatsAppRoutes } from '../src/api/routes/whatsapp.routes';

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
  console.log('=== Running Core Engine OpenWA Security Tests ===');

  const testApiKey = 'test-shared-secret-api-key-12345';
  const testWebhookSecret = 'test-webhook-hmac-secret-67890';

  // 1. Mock authenticated OpenWA Gateway to verify OpenWABridge headers
  const seenRequests: Array<{ path: string; auth?: string; apiKey?: string }> = [];
  const mockGateway = express();
  mockGateway.use(express.json());
  mockGateway.use('/api', (req, res, next) => {
    const auth = req.header('authorization');
    const apiKey = req.header('x-api-key');
    seenRequests.push({ path: req.path, auth, apiKey });
    if (auth !== `Bearer ${testApiKey}` && apiKey !== testApiKey) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    return next();
  });

  mockGateway.get('/api/sessions/:sessionId', (req, res) => {
    res.json({ id: req.params.sessionId, status: 'SCAN_QR_CODE' });
  });

  mockGateway.get('/api/:sessionId/auth/qr', (_req, res) => {
    const pngBytes = Buffer.from('fake-png-bytes');
    res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': pngBytes.length });
    res.end(pngBytes);
  });

  mockGateway.post('/api/sendText', (req, res) => {
    res.json({ id: 'wamid_test', status: 'SENT', to: req.body.chatId, text: req.body.text });
  });

  const gw = await listen(mockGateway);

  try {
    const bridge = new OpenWABridge(
      {} as any,
      {} as any,
      gw.baseUrl,
      'http://127.0.0.1:1',
      'default',
      testApiKey
    );

    // 1a. getSessionStatus + QR retrieval
    const statusRes = await bridge.getSessionStatus('default');
    assert.strictEqual(statusRes.status, 'SCAN_QR_CODE', 'Expected SCAN_QR_CODE status');
    assert(
      statusRes.qrCode && statusRes.qrCode.startsWith('data:image/png;base64,'),
      'Expected base64 PNG QR data URL'
    );

    // 1b. sendText
    const sent = await bridge.sendText('919876543210', 'Hello from test');
    assert.strictEqual(sent, true, 'Expected sendText to succeed with valid API key');

    assert.strictEqual(seenRequests.length, 3, 'Expected 3 authenticated gateway requests');
    for (const reqInfo of seenRequests) {
      assert.strictEqual(reqInfo.auth, `Bearer ${testApiKey}`, `Missing Bearer header on ${reqInfo.path}`);
      assert.strictEqual(reqInfo.apiKey, testApiKey, `Missing X-API-Key header on ${reqInfo.path}`);
    }
    console.log('  PASS: OpenWABridge sends OPENWA_API_KEY headers on status, QR, and sendText');

    // 1c. Unauthenticated bridge fails closed
    const prevKey = process.env.OPENWA_API_KEY;
    delete process.env.OPENWA_API_KEY;
    try {
      const unauthBridge = new OpenWABridge({} as any, {} as any, gw.baseUrl, 'http://127.0.0.1:1', 'default', '');
      const unauthSent = await unauthBridge.sendText('919876543210', 'Should fail');
      assert.strictEqual(unauthSent, false, 'Expected sendText without API key to fail');
    } finally {
      if (prevKey !== undefined) process.env.OPENWA_API_KEY = prevKey;
    }
    console.log('  PASS: Unauthenticated OpenWABridge is rejected by gateway');
  } finally {
    await close(gw.server);
  }

  // 2. Test POST /whatsapp/openwa/webhook HMAC-SHA256 verification
  const coreApp = express();
  coreApp.use(
    express.json({
      verify: (req: any, _res, buf) => {
        req.rawBody = buf;
      },
    })
  );
  const dummyWebhookHandler = {
    handleVerification: (_req: any, res: any) => res.sendStatus(200),
    handleIncoming: (_req: any, res: any) => res.sendStatus(200),
  } as any;
  coreApp.use('/whatsapp', createWhatsAppRoutes(dummyWebhookHandler));

  const core = await listen(coreApp);
  const prevWebhookSecret = process.env.OPENWA_WEBHOOK_SECRET;

  try {
    const webhookPayload = {
      event: 'message',
      session: 'default',
      payload: {
        id: 'wamid_1',
        from: '919876543210@c.us',
        to: '918888888888@c.us',
        body: 'catalog',
        type: 'chat',
      },
    };
    const rawBody = JSON.stringify(webhookPayload);

    // 2a. Missing secret configured -> 401
    delete process.env.OPENWA_WEBHOOK_SECRET;
    const noSecretRes = await axios.post(`${core.baseUrl}/whatsapp/openwa/webhook`, rawBody, {
      headers: { 'Content-Type': 'application/json' },
      validateStatus: () => true,
    });
    assert.strictEqual(noSecretRes.status, 401, 'Expected 401 when OPENWA_WEBHOOK_SECRET is unset');

    // Configure webhook secret
    process.env.OPENWA_WEBHOOK_SECRET = testWebhookSecret;

    // 2b. Missing signature header -> 401
    const unsignedRes = await axios.post(`${core.baseUrl}/whatsapp/openwa/webhook`, rawBody, {
      headers: { 'Content-Type': 'application/json' },
      validateStatus: () => true,
    });
    assert.strictEqual(unsignedRes.status, 401, 'Expected 401 for unsigned webhook');

    // 2c. Malformed signature header -> 401
    const malformedRes = await axios.post(`${core.baseUrl}/whatsapp/openwa/webhook`, rawBody, {
      headers: {
        'Content-Type': 'application/json',
        'X-OpenWA-Signature-256': 'sha256=not-a-valid-hex-digest',
      },
      validateStatus: () => true,
    });
    assert.strictEqual(malformedRes.status, 401, 'Expected 401 for malformed signature');

    // 2d. Tampered payload -> 401
    const validSig = crypto
      .createHmac('sha256', testWebhookSecret)
      .update(rawBody, 'utf8')
      .digest('hex');
    const tamperedBody = JSON.stringify({ ...webhookPayload, session: 'tampered' });
    const tamperedRes = await axios.post(`${core.baseUrl}/whatsapp/openwa/webhook`, tamperedBody, {
      headers: {
        'Content-Type': 'application/json',
        'X-OpenWA-Signature-256': `sha256=${validSig}`,
      },
      validateStatus: () => true,
    });
    assert.strictEqual(tamperedRes.status, 401, 'Expected 401 for tampered webhook payload');

    // 2e. Valid signature -> 200
    const validRes = await axios.post(`${core.baseUrl}/whatsapp/openwa/webhook`, rawBody, {
      headers: {
        'Content-Type': 'application/json',
        'X-OpenWA-Signature-256': `sha256=${validSig}`,
      },
      validateStatus: () => true,
    });
    assert.strictEqual(validRes.status, 200, 'Expected 200 for validly signed webhook');
    console.log('  PASS: /whatsapp/openwa/webhook enforces HMAC-SHA256 signature verification');
  } finally {
    if (prevWebhookSecret !== undefined) {
      process.env.OPENWA_WEBHOOK_SECRET = prevWebhookSecret;
    } else {
      delete process.env.OPENWA_WEBHOOK_SECRET;
    }
    await close(core.server);
  }

  console.log('=== ALL CORE ENGINE OPENWA SECURITY TESTS PASSED! ===');
}

runTests().catch((err) => {
  console.error('OPENWA SECURITY TEST FAILED:', err);
  process.exit(1);
});
