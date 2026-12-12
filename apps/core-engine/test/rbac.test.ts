import assert from 'assert';
import crypto from 'crypto';
import express from 'express';
import http from 'http';
import { createAppRoutes } from '../src/api/routes/app.routes';
import {
  createAuthMiddleware,
  createWebhookHmacMiddleware,
  signRbacToken,
} from '../src/api/middleware/rbac.middleware';

const JWT_SECRET = 'test-rbac-jwt-secret-key';
const WHATSAPP_SECRET = 'test-whatsapp-hmac-secret';
const ONDC_SECRET = 'test-ondc-hmac-secret';

async function runTests() {
  console.log('🔐 Starting Core Engine Five-Tier RBAC & Webhook HMAC API Tests...');

  const routedEvents: unknown[] = [];
  const mockEventRouter = {
    route: async (event: unknown) => {
      routedEvents.push(event);
    },
  } as any;

  const mockPrisma = {} as any;

  const app = express();
  app.use(
    express.json({
      verify: (req, _res, buf) => {
        (req as express.Request).rawBody = buf;
      },
    })
  );

  app.use(
    '/api',
    createAuthMiddleware({ jwtSecret: JWT_SECRET, publicPaths: ['/health', '/info'] }),
    createAppRoutes(mockEventRouter, mockPrisma, { jwtSecret: JWT_SECRET })
  );

  app.post(
    '/whatsapp/webhook',
    createWebhookHmacMiddleware({
      headerName: 'x-hub-signature-256',
      secret: WHATSAPP_SECRET,
      secretEnvVar: 'WHATSAPP_APP_SECRET',
      prefix: 'sha256=',
    }),
    (_req, res) => res.status(200).json({ ok: true })
  );

  app.post(
    '/ondc/search',
    createWebhookHmacMiddleware({
      headerName: 'x-ondc-signature',
      secret: ONDC_SECRET,
      secretEnvVar: 'ONDC_WEBHOOK_SECRET',
      prefix: 'sha256=',
    }),
    (_req, res) => res.status(200).json({ ok: true })
  );

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address === 'object', 'Server must bind to a port');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const token = (claims: Record<string, unknown>) =>
    `Bearer ${signRbacToken({ uid: 'u1', ...claims }, JWT_SECRET)}`;

  const post = (
    path: string,
    body: Record<string, unknown>,
    headers: Record<string, string> = {}
  ) =>
    fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });

  try {
    // 1. Missing token -> 401 on all protected endpoints
    for (const [path, payload] of [
      ['/api/sales', { amount: 100, mode: 'CASH', storeId: 'shop_1' }],
      ['/api/onboard', { phone: '+919876543210', storeName: 'Test Kirana' }],
      ['/api/inventory/intent', { storeId: 'shop_1', intent: 'STOCK_IN', quantity: 5 }],
    ] as const) {
      const res = await post(path, payload as Record<string, unknown>);
      assert.strictEqual(res.status, 401, `Expected 401 for unauthenticated ${path}`);
    }

    // 2. Invalid/expired token -> 401
    const badSigRes = await post(
      '/api/sales',
      { amount: 100, mode: 'CASH' },
      { authorization: 'Bearer invalid.jwt.token' }
    );
    assert.strictEqual(badSigRes.status, 401);

    const expiredRes = await post(
      '/api/sales',
      { amount: 100, mode: 'CASH' },
      { authorization: token({ role: 'super_admin', exp: Math.floor(Date.now() / 1000) - 60 }) }
    );
    assert.strictEqual(expiredRes.status, 401);

    // 3. Unrecognized / legacy / system actor role -> 403 (deny-by-default)
    for (const badRole of ['owner', 'operator', 'bot', 'ai', 'system', 'unknown']) {
      const res = await post(
        '/api/sales',
        { amount: 100, mode: 'CASH' },
        { authorization: token({ role: badRole }) }
      );
      assert.strictEqual(res.status, 403, `Expected 403 for unrecognized role '${badRole}'`);
    }

    // 4. /api/onboard: allows super_admin and sales_rep; denies delivery_lead, finance, client
    assert.strictEqual(
      (
        await post(
          '/api/onboard',
          { phone: '+919876543210', storeName: 'Growth Shop' },
          { authorization: token({ role: 'sales_rep' }) }
        )
      ).status,
      202
    );
    assert.strictEqual(
      (
        await post(
          '/api/onboard',
          { phone: '+919876543211', storeName: 'Founder Shop' },
          { authorization: token({ role: 'super_admin' }) }
        )
      ).status,
      202
    );
    for (const deniedRole of ['delivery_lead', 'finance', 'client']) {
      const res = await post(
        '/api/onboard',
        { phone: '+919876543212', storeName: 'Denied Shop' },
        { authorization: token({ role: deniedRole, shopId: 'shop_1' }) }
      );
      assert.strictEqual(res.status, 403, `Expected 403 for '${deniedRole}' on /api/onboard`);
    }

    // 5. /api/sales: allows super_admin, finance, sales_rep, client (own shop); denies delivery_lead and cross-shop client
    for (const allowed of [
      { role: 'super_admin' },
      { role: 'finance' },
      { role: 'sales_rep' },
      { role: 'client', shopId: 'shop_1' },
    ]) {
      const res = await post(
        '/api/sales',
        { amount: 250, mode: 'UPI', storeId: 'shop_1' },
        { authorization: token(allowed) }
      );
      assert.strictEqual(res.status, 201, `Expected 201 for '${allowed.role}' on /api/sales`);
    }

    assert.strictEqual(
      (
        await post(
          '/api/sales',
          { amount: 250, mode: 'UPI', storeId: 'shop_1' },
          { authorization: token({ role: 'delivery_lead' }) }
        )
      ).status,
      403
    );

    // Client cross-shop isolation
    assert.strictEqual(
      (
        await post(
          '/api/sales',
          { amount: 250, mode: 'UPI', storeId: 'shop_other' },
          { authorization: token({ role: 'client', shopId: 'shop_1' }) }
        )
      ).status,
      403
    );

    // 6. /api/inventory/intent: allows super_admin, delivery_lead, client (own shop); denies sales_rep, finance, cross-shop client
    for (const allowed of [
      { role: 'super_admin' },
      { role: 'delivery_lead' },
      { role: 'client', shopId: 'shop_1' },
    ]) {
      const res = await post(
        '/api/inventory/intent',
        { storeId: 'shop_1', intent: 'STOCK_IN', quantity: 10 },
        { authorization: token(allowed) }
      );
      assert.strictEqual(res.status, 202, `Expected 202 for '${allowed.role}' on /api/inventory/intent`);
    }

    for (const denied of [
      { role: 'sales_rep' },
      { role: 'finance' },
      { role: 'client', shopId: 'shop_2' },
    ]) {
      const res = await post(
        '/api/inventory/intent',
        { storeId: 'shop_1', intent: 'STOCK_IN', quantity: 10 },
        { authorization: token(denied) }
      );
      assert.strictEqual(res.status, 403, `Expected 403 for '${denied.role}' on /api/inventory/intent`);
    }

    // 7. Webhook HMAC verification on /whatsapp and /ondc
    const waBody = JSON.stringify({ object: 'whatsapp_business_account', entry: [] });
    const waSig = `sha256=${crypto.createHmac('sha256', WHATSAPP_SECRET).update(waBody).digest('hex')}`;

    assert.strictEqual(
      (await fetch(`${baseUrl}/whatsapp/webhook`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: waBody,
      })).status,
      401
    );
    assert.strictEqual(
      (await fetch(`${baseUrl}/whatsapp/webhook`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-hub-signature-256': waSig },
        body: waBody,
      })).status,
      200
    );

    const ondcBody = JSON.stringify({ context: { action: 'search' } });
    const ondcSig = `sha256=${crypto.createHmac('sha256', ONDC_SECRET).update(ondcBody).digest('hex')}`;
    assert.strictEqual(
      (await fetch(`${baseUrl}/ondc/search`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-ondc-signature': 'sha256=bad' },
        body: ondcBody,
      })).status,
      401
    );
    assert.strictEqual(
      (await fetch(`${baseUrl}/ondc/search`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-ondc-signature': ondcSig },
        body: ondcBody,
      })).status,
      200
    );

    console.log('✅ All Core Engine RBAC & Webhook HMAC API tests PASSED!');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

runTests().catch((err) => {
  console.error('❌ Core Engine RBAC tests failed:', err);
  process.exit(1);
});
