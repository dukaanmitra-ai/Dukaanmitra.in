import assert from 'assert';
import crypto from 'crypto';
import express from 'express';
import http from 'http';
import { createAppRoutes } from '../src/api/routes/app.routes';
import { createWhatsAppRoutes } from '../src/api/routes/whatsapp.routes';
import { createOndcRoutes } from '../src/api/routes/ondc.routes';
import { WhatsAppWebhookHandler } from '../src/channels/whatsapp/webhook.handler';
import {
  AuthenticatedRequest,
  signJwt,
  verifyJwt,
  assertProductionSecrets,
} from '../src/api/middleware/auth.middleware';

interface HttpResult {
  status: number;
  body: any;
  text: string;
}

async function request(
  baseUrl: string,
  method: string,
  path: string,
  options: { headers?: Record<string, string>; body?: any } = {}
): Promise<HttpResult> {
  const url = new URL(path, baseUrl);
  const payload = options.body !== undefined
    ? (typeof options.body === 'string' ? options.body : JSON.stringify(options.body))
    : undefined;

  return new Promise((resolve, reject) => {
    const req = http.request(
      url,
      {
        method,
        headers: {
          ...(payload !== undefined ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload).toString() } : {}),
          ...(options.headers || {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let body: any = text;
          try {
            body = JSON.parse(text);
          } catch {
            // plain text
          }
          resolve({ status: res.statusCode || 0, body, text });
        });
      }
    );
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

async function runTests() {
  console.log('🔐 Starting Core-Engine Auth, RBAC, Tenant Isolation & Webhook Security Suite...');

  // Configure test secrets
  process.env.JWT_SECRET = 'test-shared-jwt-secret-key-2026';
  process.env.WHATSAPP_VERIFY_TOKEN = 'test-meta-verify-token';
  process.env.WHATSAPP_APP_SECRET = 'test-meta-app-secret';
  process.env.OPENWA_WEBHOOK_SECRET = 'test-openwa-secret';

  // Generate Ed25519 keypair for ONDC Beckn verification
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  process.env.ONDC_SIGNING_PUBLIC_KEY = pubPem;

  // In-memory mock Prisma & EventRouter
  const products = new Map<string, any>([
    ['prod_store_a', { id: 'prod_store_a', storeId: 'store_a', sku: 'ATTA5', name: 'Atta 5kg', sellPrice: 210, currentStock: 15, lowStockAlert: 5, isActive: true, isService: false }],
    ['prod_store_b', { id: 'prod_store_b', storeId: 'store_b', sku: 'OIL1L', name: 'Oil 1L', sellPrice: 145, currentStock: 20, lowStockAlert: 5, isActive: true, isService: false }],
  ]);

  const mockPrisma: any = {
    product: {
      findUnique: async ({ where }: any) => products.get(where.id) || null,
      findMany: async ({ where }: any) => Array.from(products.values()).filter((p) => p.storeId === where.storeId && p.isActive),
      update: async ({ where, data }: any) => {
        const cur = products.get(where.id);
        const updated = { ...cur, ...data };
        products.set(where.id, updated);
        return updated;
      },
    },
    whatsAppMessage: {
      findUnique: async () => null,
      create: async () => ({}),
    },
    knowledgeDoc: {
      findMany: async () => [],
    },
  };

  const routedEvents: any[] = [];
  const mockEventRouter: any = {
    route: async (ev: any) => {
      routedEvents.push(ev);
    },
  };

  const app = express();
  app.use(express.json({
    verify: (req, _res, buf) => {
      (req as AuthenticatedRequest).rawBody = buf;
    },
  }));

  const webhookHandler = new WhatsAppWebhookHandler(
    mockPrisma,
    mockEventRouter,
    process.env.WHATSAPP_VERIFY_TOKEN,
    process.env.WHATSAPP_APP_SECRET
  );

  app.use('/api', createAppRoutes(mockEventRouter, mockPrisma));
  app.use('/whatsapp', createWhatsAppRoutes(webhookHandler));
  app.use('/ondc', createOndcRoutes(mockPrisma, mockEventRouter));

  const server = app.listen(0);
  const port = (server.address() as any).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Public health & template catalog endpoints remain accessible without auth
    const apiHealth = await request(baseUrl, 'GET', '/api/health');
    assert.strictEqual(apiHealth.status, 200);
    const ondcHealth = await request(baseUrl, 'GET', '/ondc/health');
    assert.strictEqual(ondcHealth.status, 200);
    const munimHealth = await request(baseUrl, 'GET', '/whatsapp/munim/health');
    assert.strictEqual(munimHealth.status, 200);
    const templatesRes = await request(baseUrl, 'GET', '/api/templates');
    assert.strictEqual(templatesRes.status, 200);
    assert.strictEqual(templatesRes.body.success, true);
    console.log('   ✓ Public health and template catalog endpoints remain accessible');

    // 2. Unauthenticated requests to protected routes return 401
    for (const [method, path, body] of [
      ['GET', '/api/stores/store_a/inventory', undefined],
      ['PATCH', '/api/products/prod_store_a', { sellPrice: 220 }],
      ['POST', '/api/products/prod_store_a/archive', {}],
      ['POST', '/whatsapp/openwa/send', { to: '919999999999', message: 'hi' }],
      ['POST', '/whatsapp/munim/parse', { text: 'Ramesh ko 200 udhaar' }],
      ['POST', '/ondc/catalog/store_a/sync', {}],
    ] as const) {
      const r = await request(baseUrl, method, path, body ? { body } : {});
      assert.strictEqual(r.status, 401, `Expected 401 for unauthenticated ${method} ${path}, got ${r.status}`);
    }
    console.log('   ✓ Unauthenticated requests to protected routes return HTTP 401');

    // 3. Expired and tampered tokens are rejected with 401
    const expiredToken = signJwt({ sub: 'u1', tenant_id: 'store_a', role: 'owner', exp: Math.floor(Date.now() / 1000) - 60 });
    const expiredRes = await request(baseUrl, 'GET', '/api/stores/store_a/inventory', {
      headers: { Authorization: `Bearer ${expiredToken}` },
    });
    assert.strictEqual(expiredRes.status, 401);

    const ownerAToken = signJwt({ sub: 'u_owner_a', tenant_id: 'store_a', role: 'owner' });
    const tamperedToken = ownerAToken.slice(0, -4) + 'AAAA';
    const tamperedRes = await request(baseUrl, 'GET', '/api/stores/store_a/inventory', {
      headers: { Authorization: `Bearer ${tamperedToken}` },
    });
    assert.strictEqual(tamperedRes.status, 401);
    console.log('   ✓ Expired and tampered JWTs rejected with HTTP 401');

    // 4. Same-tenant access succeeds; cross-tenant access returns 403 and leaves DB unchanged
    const ownInv = await request(baseUrl, 'GET', '/api/stores/store_a/inventory', {
      headers: { Authorization: `Bearer ${ownerAToken}` },
    });
    assert.strictEqual(ownInv.status, 200);

    const crossInv = await request(baseUrl, 'GET', '/api/stores/store_b/inventory', {
      headers: { Authorization: `Bearer ${ownerAToken}` },
    });
    assert.strictEqual(crossInv.status, 403);

    const crossOndcSync = await request(baseUrl, 'POST', '/ondc/catalog/store_b/sync', {
      headers: { Authorization: `Bearer ${ownerAToken}` },
    });
    assert.strictEqual(crossOndcSync.status, 403);

    const crossPatch = await request(baseUrl, 'PATCH', '/api/products/prod_store_b', {
      headers: { Authorization: `Bearer ${ownerAToken}` },
      body: { sellPrice: 1 },
    });
    assert.strictEqual(crossPatch.status, 403);
    assert.strictEqual(products.get('prod_store_b').sellPrice, 145, 'Cross-tenant product must remain unchanged');

    const crossArchive = await request(baseUrl, 'POST', '/api/products/prod_store_b/archive', {
      headers: { Authorization: `Bearer ${ownerAToken}` },
    });
    assert.strictEqual(crossArchive.status, 403);
    assert.strictEqual(products.get('prod_store_b').isActive, true, 'Cross-tenant product must remain active');
    console.log('   ✓ Cross-tenant requests rejected with HTTP 403 and DB untouched');

    // 5. PATCH /api/products/:id rejects disallowed fields (storeId, currentStock) and allows valid fields
    const badFieldStoreId = await request(baseUrl, 'PATCH', '/api/products/prod_store_a', {
      headers: { Authorization: `Bearer ${ownerAToken}` },
      body: { storeId: 'store_b', sellPrice: 225 },
    });
    assert.strictEqual(badFieldStoreId.status, 400);
    assert.strictEqual(products.get('prod_store_a').storeId, 'store_a');

    const badFieldStock = await request(baseUrl, 'PATCH', '/api/products/prod_store_a', {
      headers: { Authorization: `Bearer ${ownerAToken}` },
      body: { currentStock: 9999 },
    });
    assert.strictEqual(badFieldStock.status, 400);
    assert.strictEqual(products.get('prod_store_a').currentStock, 15);

    const validPatch = await request(baseUrl, 'PATCH', '/api/products/prod_store_a', {
      headers: { Authorization: `Bearer ${ownerAToken}` },
      body: { sellPrice: 225 },
    });
    assert.strictEqual(validPatch.status, 200);
    assert.strictEqual(products.get('prod_store_a').sellPrice, 225);
    console.log('   ✓ Product PATCH allowlist rejects storeId/currentStock and applies allowed updates');

    // 6. Meta WhatsApp webhook HMAC-SHA256 verification and verify token
    const badVerify = await request(baseUrl, 'GET', '/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=default_verify_token&hub.challenge=123');
    assert.strictEqual(badVerify.status, 403);

    const goodVerify = await request(baseUrl, 'GET', '/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=test-meta-verify-token&hub.challenge=challenge_ok');
    assert.strictEqual(goodVerify.status, 200);
    assert.strictEqual(goodVerify.text, 'challenge_ok');

    const metaPayload = JSON.stringify({ object: 'whatsapp_business_account', entry: [] });
    const unsignedMeta = await request(baseUrl, 'POST', '/whatsapp/webhook', { body: metaPayload });
    assert.strictEqual(unsignedMeta.status, 401);

    const validMetaSig = 'sha256=' + crypto.createHmac('sha256', process.env.WHATSAPP_APP_SECRET).update(metaPayload).digest('hex');
    const signedMeta = await request(baseUrl, 'POST', '/whatsapp/webhook', {
      headers: { 'X-Hub-Signature-256': validMetaSig },
      body: metaPayload,
    });
    assert.strictEqual(signedMeta.status, 200);
    console.log('   ✓ Meta webhook HMAC-SHA256 and verify_token checks verified');

    // 7. OpenWA webhook secret verification & /openwa/send RBAC
    const unsignedOpenWa = await request(baseUrl, 'POST', '/whatsapp/openwa/webhook', { body: { from: '91999', body: 'hi' } });
    assert.strictEqual(unsignedOpenWa.status, 401);

    const signedOpenWa = await request(baseUrl, 'POST', '/whatsapp/openwa/webhook', {
      headers: { 'X-OpenWA-Secret': process.env.OPENWA_WEBHOOK_SECRET },
      body: { from: '91999', body: 'hi' },
    });
    assert.strictEqual(signedOpenWa.status, 200);

    const viewerToken = signJwt({ sub: 'u_view', tenant_id: 'store_a', role: 'viewer' });
    const viewerSend = await request(baseUrl, 'POST', '/whatsapp/openwa/send', {
      headers: { Authorization: `Bearer ${viewerToken}` },
      body: { to: '919999999999', message: 'test' },
    });
    assert.strictEqual(viewerSend.status, 403);

    const ownerSend = await request(baseUrl, 'POST', '/whatsapp/openwa/send', {
      headers: { Authorization: `Bearer ${ownerAToken}` },
      body: { to: '919999999999', message: 'test' },
    });
    assert.strictEqual(ownerSend.status, 200);
    console.log('   ✓ OpenWA webhook secret and /openwa/send auth/RBAC verified');

    // 8. ONDC Beckn Ed25519 signature verification
    const ondcBody = JSON.stringify({
      context: { domain: 'ONDC:RET10', action: 'search', bap_id: 'buyer.ondc.org', transaction_id: 'tx1', message_id: 'm1' },
      message: { intent: { item: { descriptor: { name: 'Atta' } } } },
    });
    const unsignedOndc = await request(baseUrl, 'POST', '/ondc/search', { body: ondcBody });
    assert.strictEqual(unsignedOndc.status, 401);

    const nowSec = Math.floor(Date.now() / 1000);
    const created = String(nowSec);
    const expires = String(nowSec + 300);
    const digest = crypto.createHash('blake2b512').update(Buffer.from(ondcBody, 'utf8')).digest('base64');
    const signingString = `(created): ${created}\n(expires): ${expires}\ndigest: BLAKE-512=${digest}`;
    const edSig = crypto.sign(null, Buffer.from(signingString, 'utf8'), privateKey).toString('base64');
    const authHeader = `Signature keyId="buyer.ondc.org|k1|ed25519",algorithm="ed25519",created="${created}",expires="${expires}",headers="(created) (expires) digest",signature="${edSig}"`;

    const signedOndc = await request(baseUrl, 'POST', '/ondc/search', {
      headers: { Authorization: authHeader },
      body: ondcBody,
    });
    assert.strictEqual(signedOndc.status, 200);
    assert.strictEqual(signedOndc.body.context.action, 'on_search');

    // Invalid signature fails closed
    const badOndc = await request(baseUrl, 'POST', '/ondc/search', {
      headers: { Authorization: authHeader.replace(edSig, Buffer.from('bad').toString('base64')) },
      body: ondcBody,
    });
    assert.strictEqual(badOndc.status, 401);
    console.log('   ✓ ONDC Beckn Ed25519 signature verification passed');

    // 9. Fail-closed production check when JWT_SECRET is missing
    const prevEnv = process.env.NODE_ENV;
    const prevSecret = process.env.JWT_SECRET;
    process.env.NODE_ENV = 'production';
    delete process.env.JWT_SECRET;
    assert.throws(() => assertProductionSecrets(), /JWT_SECRET/);
    process.env.NODE_ENV = prevEnv;
    process.env.JWT_SECRET = prevSecret;
    const verifiedClaims = verifyJwt(ownerAToken);
    assert.strictEqual(verifiedClaims.sub, 'u_owner_a');
    assert.strictEqual(verifiedClaims.tenantId, 'store_a');
    assert.strictEqual(verifiedClaims.role, 'owner');
    console.log('   ✓ Production fail-closed secret guard verified');

    console.log('🎉 ALL CORE-ENGINE AUTH, RBAC & WEBHOOK SECURITY TESTS PASSED!');
  } finally {
    server.close();
  }
}

runTests().catch((err) => {
  console.error('❌ Security test failed:', err);
  process.exit(1);
});
