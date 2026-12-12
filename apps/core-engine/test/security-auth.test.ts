import assert from 'assert';
import crypto from 'crypto';
import http from 'http';
import express from 'express';

import {
  RawBodyRequest,
  requireBearerAuth,
  verifyBecknSignature,
  verifyMetaWhatsAppSignature,
  verifyOpenWaSignature,
} from '../src/api/middleware/auth.middleware';
import { WhatsAppWebhookHandler } from '../src/channels/whatsapp/webhook.handler';
import { createWhatsAppRoutes } from '../src/api/routes/whatsapp.routes';
import { createAppRoutes } from '../src/api/routes/app.routes';
import { createOndcRoutes } from '../src/api/routes/ondc.routes';

async function requestJson(
  port: number,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {}
): Promise<{ status: number; body: any }> {
  const payload = body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined;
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
  console.log('🔒 Starting Core Engine RBAC & Signed Webhook Security Suite...\n');

  process.env.WHATSAPP_APP_SECRET = 'meta_test_secret_123';
  process.env.WHATSAPP_VERIFY_TOKEN = 'verify_tok_123';
  process.env.OPENWA_WEBHOOK_SECRET = 'openwa_hmac_secret_456';
  process.env.CORE_ENGINE_API_TOKEN = 'core_bearer_token_789';
  process.env.ONDC_SIGNING_SECRET = 'ondc_beckn_secret_000';

  let prismaWrites = 0;
  let routedEvents = 0;

  const mockPrisma = {
    whatsAppMessage: {
      findUnique: async () => null,
      create: async () => {
        prismaWrites += 1;
        return { id: 'msg_1' };
      },
    },
    product: {
      findMany: async () => [],
    },
    knowledgeDoc: {
      findMany: async () => [],
    },
  } as any;

  const mockRouter = {
    route: async () => {
      routedEvents += 1;
    },
  } as any;

  const app = express();
  app.use(
    express.json({
      verify: (req, _res, buf) => {
        (req as RawBodyRequest).rawBody = Buffer.from(buf);
      },
    })
  );

  const webhookHandler = new WhatsAppWebhookHandler(mockPrisma, mockRouter, 'verify_tok_123');
  app.use('/whatsapp', createWhatsAppRoutes(webhookHandler, mockPrisma, mockRouter));
  app.use('/api', createAppRoutes(mockRouter, mockPrisma));
  app.use('/ondc', createOndcRoutes(mockPrisma, mockRouter));

  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = (server.address() as any).port;

  try {
    // 1. Public health endpoints must remain accessible without auth
    for (const healthPath of ['/api/health', '/whatsapp/munim/health', '/ondc/health']) {
      const res = await requestJson(port, 'GET', healthPath);
      assert.strictEqual(res.status, 200, `Expected 200 for ${healthPath}, got ${res.status}`);
    }
    console.log('  ✓ Public health endpoints accessible without auth');

    // 2. Meta WhatsApp webhook rejects missing/tampered signatures & writes zero records
    const metaPayload = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              field: 'messages',
              value: {
                messages: [{ id: 'wamid_1', from: '919999999999', type: 'text', text: { body: 'hi' } }],
              },
            },
          ],
        },
      ],
    });
    const metaUnsigned = await requestJson(port, 'POST', '/whatsapp/webhook', metaPayload);
    assert.strictEqual(metaUnsigned.status, 401);

    const metaTampered = await requestJson(port, 'POST', '/whatsapp/webhook', metaPayload, {
      'X-Hub-Signature-256': 'sha256=' + '0'.repeat(64),
    });
    assert.strictEqual(metaTampered.status, 401);
    assert.strictEqual(prismaWrites, 0, 'Zero Prisma writes on rejected Meta webhook');
    assert.strictEqual(routedEvents, 0, 'Zero EventRouter calls on rejected Meta webhook');

    const validMetaSig =
      'sha256=' + crypto.createHmac('sha256', process.env.WHATSAPP_APP_SECRET).update(metaPayload).digest('hex');
    const metaValid = await requestJson(port, 'POST', '/whatsapp/webhook', metaPayload, {
      'X-Hub-Signature-256': validMetaSig,
    });
    assert.strictEqual(metaValid.status, 200);
    assert.strictEqual(prismaWrites, 1);
    assert.strictEqual(routedEvents, 1);
    console.log('  ✓ Meta WhatsApp webhook enforces X-Hub-Signature-256 on raw body');

    // 3. Fail-closed when WHATSAPP_APP_SECRET is unset
    const savedSecret = process.env.WHATSAPP_APP_SECRET;
    delete process.env.WHATSAPP_APP_SECRET;
    const metaNoSecret = await requestJson(port, 'POST', '/whatsapp/webhook', metaPayload, {
      'X-Hub-Signature-256': validMetaSig,
    });
    assert.strictEqual(metaNoSecret.status, 503);
    process.env.WHATSAPP_APP_SECRET = savedSecret;
    console.log('  ✓ Meta WhatsApp webhook fails closed (503) when secret is missing');

    // 4. OpenWA webhook rejects unsigned/tampered & accepts valid HMAC
    const openWaPayload = JSON.stringify({ event: 'status', session: 'default', payload: {} });
    const openWaUnsigned = await requestJson(port, 'POST', '/whatsapp/openwa/webhook', openWaPayload);
    assert.strictEqual(openWaUnsigned.status, 401);

    const validOpenWaSig =
      'sha256=' + crypto.createHmac('sha256', process.env.OPENWA_WEBHOOK_SECRET).update(openWaPayload).digest('hex');
    const openWaValid = await requestJson(port, 'POST', '/whatsapp/openwa/webhook', openWaPayload, {
      'X-OpenWA-Signature': validOpenWaSig,
    });
    assert.strictEqual(openWaValid.status, 200);
    console.log('  ✓ OpenWA webhook enforces shared HMAC-SHA256 signature');

    // 5. Bearer auth on /whatsapp/openwa/send and /api/*
    const sendUnauth = await requestJson(port, 'POST', '/whatsapp/openwa/send', { to: '919999999999', message: 'hi' });
    assert.strictEqual(sendUnauth.status, 401);

    const templatesUnauth = await requestJson(port, 'GET', '/api/templates');
    assert.strictEqual(templatesUnauth.status, 401);

    const templatesAuth = await requestJson(port, 'GET', '/api/templates', undefined, {
      Authorization: `Bearer ${process.env.CORE_ENGINE_API_TOKEN}`,
    });
    assert.strictEqual(templatesAuth.status, 200);
    console.log('  ✓ Bearer auth enforced on /api/* and /whatsapp/openwa/send');

    // 6. ONDC Beckn signature check
    const ondcBody = JSON.stringify({
      context: {
        domain: 'nic2004:52110',
        country: 'IND',
        city: 'std:011',
        action: 'search',
        core_version: '1.2.0',
        bap_id: 'bap.test',
        bap_uri: 'https://bap.test',
        bpp_id: 'bpp.dukaanmitra.in',
        bpp_uri: 'https://bpp.dukaanmitra.in',
        transaction_id: 'tx-1',
        message_id: 'msg-1',
        timestamp: new Date().toISOString(),
      },
      message: { intent: {} },
    });

    const ondcUnsigned = await requestJson(port, 'POST', '/ondc/search', ondcBody);
    assert.strictEqual(ondcUnsigned.status, 401);

    const created = Math.floor(Date.now() / 1000);
    const expires = created + 300;
    const digest = crypto.createHash('blake2b512').update(Buffer.from(ondcBody, 'utf8')).digest('base64');
    const signingString = `(created): ${created}\n(expires): ${expires}\ndigest: BLAKE-512=${digest}`;
    const becknSig = crypto
      .createHmac('sha256', process.env.ONDC_SIGNING_SECRET)
      .update(signingString)
      .digest('base64');
    const authHeader = `Signature keyId="bap.test|key1|hmac-sha256",algorithm="hmac-sha256",created="${created}",expires="${expires}",headers="(created) (expires) digest",signature="${becknSig}"`;

    const ondcSigned = await requestJson(port, 'POST', '/ondc/search', ondcBody, {
      Authorization: authHeader,
    });
    assert.strictEqual(ondcSigned.status, 200);
    console.log('  ✓ ONDC /ondc/* enforces Beckn signature verification');

    console.log('\n✅ ALL CORE ENGINE SECURITY TESTS PASSED!');
  } finally {
    server.close();
  }
}

run().catch((err) => {
  console.error('❌ Core Engine security test failed:', err);
  process.exit(1);
});
