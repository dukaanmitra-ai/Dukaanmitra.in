import assert from 'assert';
import crypto from 'crypto';
import http from 'http';
import express from 'express';
import { app as gatewayApp, signOpenWaWebhookPayload } from '../src/gateway';

async function requestJson(
  port: number,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {}
): Promise<{ status: number; body: any }> {
  const payload = body !== undefined ? JSON.stringify(body) : undefined;
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method,
        headers: {
          ...(payload !== undefined ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...headers,
        },
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode || 0, body: data ? JSON.parse(data) : null });
          } catch {
            resolve({ status: res.statusCode || 0, body: data });
          }
        });
      }
    );
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

async function run() {
  console.log('🔒 Starting WhatsApp Gateway Security Suite...\n');

  process.env.OPENWA_API_KEY = 'gw_test_api_key_999';
  process.env.OPENWA_WEBHOOK_SECRET = 'shared_openwa_hmac_secret_555';
  process.env.NODE_ENV = 'test';

  // Spin up mock core-engine webhook receiver to verify signed outbound webhook
  let receivedSig = '';
  let receivedRaw = '';
  const coreApp = express();
  coreApp.use(
    express.json({
      verify: (req: any, _res, buf) => {
        req.rawBody = buf.toString('utf8');
      },
    })
  );
  coreApp.post('/whatsapp/openwa/webhook', (req: any, res) => {
    receivedSig = req.header('x-openwa-signature') || '';
    receivedRaw = req.rawBody || '';
    const expected = signOpenWaWebhookPayload(receivedRaw, process.env.OPENWA_WEBHOOK_SECRET!);
    if (
      receivedSig.length !== expected.length ||
      !crypto.timingSafeEqual(Buffer.from(receivedSig), Buffer.from(expected))
    ) {
      return res.status(401).json({ error: 'Invalid signature' });
    }
    return res.status(200).json({ status: 'success', handled: true });
  });

  const coreServer = await new Promise<http.Server>((resolve) => {
    const s = coreApp.listen(0, '127.0.0.1', () => resolve(s));
  });
  const corePort = (coreServer.address() as any).port;
  process.env.CORE_WEBHOOK_URL = `http://127.0.0.1:${corePort}/whatsapp/openwa/webhook`;

  const gwServer = await new Promise<http.Server>((resolve) => {
    const s = gatewayApp.listen(0, '127.0.0.1', () => resolve(s));
  });
  const gwPort = (gwServer.address() as any).port;

  try {
    // 1. Public /health returns 200 without leaking sensitive session details
    const health = await requestJson(gwPort, 'GET', '/health');
    assert.strictEqual(health.status, 200);
    assert.strictEqual(health.body.activeSessions, undefined);
    console.log('  ✓ /health accessible without auth and does not expose sessions');

    // 2. Unauthenticated requests to /api/sendText and pairing routes return 401
    for (const [method, path, body] of [
      ['POST', '/api/sendText', { chatId: '919999999999@c.us', text: 'hello' }],
      ['GET', '/api/sessions/default', undefined],
      ['GET', '/api/default/auth/qr', undefined],
      ['POST', '/api/sessions/default/pair-success', { phone: '919999999999' }],
      ['POST', '/api/simulate/inbound', { body: 'hi' }],
    ] as const) {
      const res = await requestJson(gwPort, method, path, body);
      assert.strictEqual(res.status, 401, `Expected 401 for unauthenticated ${method} ${path}, got ${res.status}`);
    }
    console.log('  ✓ Unauthenticated /api/* requests return 401');

    // 3. Authenticated /api/sendText succeeds
    const sendOk = await requestJson(
      gwPort,
      'POST',
      '/api/sendText',
      { chatId: '919999999999@c.us', text: 'Namaste' },
      { Authorization: `Bearer ${process.env.OPENWA_API_KEY}` }
    );
    assert.strictEqual(sendOk.status, 200);
    assert.strictEqual(sendOk.body.status, 'SENT');
    console.log('  ✓ Authenticated /api/sendText succeeds');

    // 4. Outbound webhook from /api/simulate/inbound in non-prod is HMAC-signed & verified by core-engine
    const simRes = await requestJson(
      gwPort,
      'POST',
      '/api/simulate/inbound',
      { body: 'catalog' },
      { 'X-Api-Key': process.env.OPENWA_API_KEY }
    );
    assert.strictEqual(simRes.status, 200);
    assert.strictEqual(simRes.body.deliveredToCore, true);
    assert(receivedSig.startsWith('sha256='), 'Expected sha256= HMAC header');
    console.log('  ✓ Outbound webhook signed with HMAC-SHA256 and verified by core-engine');

    // 5. /api/simulate/inbound and pair-success disabled in production
    process.env.NODE_ENV = 'production';
    const prodSim = await requestJson(
      gwPort,
      'POST',
      '/api/simulate/inbound',
      { body: 'catalog' },
      { Authorization: `Bearer ${process.env.OPENWA_API_KEY}` }
    );
    assert.strictEqual(prodSim.status, 403);

    const prodPair = await requestJson(
      gwPort,
      'POST',
      '/api/sessions/default/pair-success',
      { phone: '919999999999' },
      { Authorization: `Bearer ${process.env.OPENWA_API_KEY}` }
    );
    assert.strictEqual(prodPair.status, 403);
    console.log('  ✓ Simulation and pair-success disabled in NODE_ENV=production');

    console.log('\n✅ ALL WHATSAPP GATEWAY SECURITY TESTS PASSED!');
  } finally {
    gwServer.close();
    coreServer.close();
  }
}

run().catch((err) => {
  console.error('❌ WhatsApp Gateway security test failed:', err);
  process.exit(1);
});
