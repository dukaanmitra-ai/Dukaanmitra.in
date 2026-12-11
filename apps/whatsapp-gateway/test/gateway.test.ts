import assert from 'assert';
import http from 'http';
import os from 'os';
import path from 'path';
import { createGatewayApp, WhatsAppTransport } from '../src/gateway';

function requestJson(
  port: number,
  method: string,
  urlPath: string,
  body?: unknown
): Promise<{ status: number; data: any }> {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : undefined;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method,
        headers: payload
          ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
          : {},
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => (raw += chunk));
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode || 0, data: raw ? JSON.parse(raw) : {} });
          } catch {
            resolve({ status: res.statusCode || 0, data: raw });
          }
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function runTests() {
  console.log('🧪 Running WhatsApp Gateway Production Guardrails & Transport Tests...\n');

  const tmpSessionDir = path.join(os.tmpdir(), `dm-gateway-test-${Date.now()}`);
  const prevEnv = process.env.NODE_ENV;

  // 1. Production mode with unconfigured transport: blocks simulate, dummy QR, fake wamid_DM_*, marks /health 503
  process.env.NODE_ENV = 'production';
  const unconfiguredTransport: WhatsAppTransport = {
    name: 'meta_cloud_api',
    isConfigured: () => false,
    sendText: async () => { throw new Error('not configured'); },
  };
  const prodApp = createGatewayApp({ transport: unconfiguredTransport, sessionDataPath: tmpSessionDir });
  const prodServer = prodApp.listen(0);
  const prodPort = (prodServer.address() as any).port;

  try {
    const health = await requestJson(prodPort, 'GET', '/health');
    assert.strictEqual(health.status, 503, 'Unconfigured production gateway must report unhealthy 503');
    assert.strictEqual(health.data.status, 'unhealthy');

    const sim = await requestJson(prodPort, 'POST', '/api/simulate/inbound', { body: 'hi' });
    assert.strictEqual(sim.status, 403, '/api/simulate/inbound must be blocked in production');

    const qr = await requestJson(prodPort, 'GET', '/api/default/auth/qr');
    assert.strictEqual(qr.status, 503, 'Dummy QR generation must be blocked in production');

    const sendUnconf = await requestJson(prodPort, 'POST', '/api/sendText', { chatId: '919876543210@c.us', text: 'hello' });
    assert.strictEqual(sendUnconf.status, 503, 'Unconfigured sendText must fail with 503, never fake wamid_DM_*');
    assert(!String(sendUnconf.data.id || '').startsWith('wamid_DM_'));
    console.log('   ✓ Production unconfigured guardrails passed');
  } finally {
    prodServer.close();
  }

  // 2. Production mode with configured real transport: /health 200, /api/sendText returns real provider ID, errors propagate 502
  let shouldFail = false;
  const realTransport: WhatsAppTransport = {
    name: 'meta_cloud_api',
    isConfigured: () => true,
    sendText: async () => {
      if (shouldFail) throw new Error('Meta API 500 error');
      return { id: 'wamid.HBgLOTE5ODc2NTQzMjEwFQIAERgS', status: 'SENT' };
    },
  };
  const okApp = createGatewayApp({ transport: realTransport, sessionDataPath: tmpSessionDir });
  const okServer = okApp.listen(0);
  const okPort = (okServer.address() as any).port;

  try {
    const health = await requestJson(okPort, 'GET', '/health');
    assert.strictEqual(health.status, 200);
    assert.strictEqual(health.data.status, 'online');

    const sent = await requestJson(okPort, 'POST', '/api/sendText', { chatId: '919876543210@c.us', text: 'Saved!' });
    assert.strictEqual(sent.status, 200);
    assert.strictEqual(sent.data.id, 'wamid.HBgLOTE5ODc2NTQzMjEwFQIAERgS');

    shouldFail = true;
    const failed = await requestJson(okPort, 'POST', '/api/sendText', { chatId: '919876543210@c.us', text: 'Saved!' });
    assert.strictEqual(failed.status, 502, 'Delivery failure must propagate HTTP 502');
    console.log('   ✓ Real transport delivery and error propagation passed');
  } finally {
    okServer.close();
    process.env.NODE_ENV = prevEnv;
  }

  console.log('\n🎉 ALL WHATSAPP GATEWAY TESTS PASSED!\n');
}

runTests().catch((err) => {
  console.error('❌ Gateway test failed:', err);
  process.exit(1);
});
