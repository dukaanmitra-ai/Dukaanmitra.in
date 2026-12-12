import assert from 'assert';
import express from 'express';
import http from 'http';
import { createAppRoutes } from '../src/api/routes/app.routes';
import { createWhatsAppRoutes } from '../src/api/routes/whatsapp.routes';
import { createOndcRoutes } from '../src/api/routes/ondc.routes';
import { createAuthMiddleware, signBearerToken } from '../src/api/middleware/auth.middleware';

const TEST_SECRET = 'core-engine-test-secret-0123456789';

interface HttpResult {
  status: number;
  body: any;
}

function sendRequest(
  port: number,
  method: string,
  path: string,
  options?: { token?: string; body?: unknown }
): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const payload = options?.body !== undefined ? JSON.stringify(options.body) : undefined;
    const headers: Record<string, string> = {};
    if (options?.token) {
      headers['Authorization'] = options.token.startsWith('Bearer ')
        ? options.token
        : `Bearer ${options.token}`;
    }
    if (payload !== undefined) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload).toString();
    }

    const req = http.request(
      { hostname: '127.0.0.1', port, path, method, headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let parsed: any = text;
          try {
            parsed = JSON.parse(text);
          } catch {
            // plain text response
          }
          resolve({ status: res.statusCode ?? 0, body: parsed });
        });
      }
    );
    req.on('error', reject);
    if (payload !== undefined) {
      req.write(payload);
    }
    req.end();
  });
}

async function runTests() {
  const products = new Map<string, any>([
    [
      'prod-a',
      {
        id: 'prod-a',
        storeId: 'store-a',
        name: 'Tata Tea 250g',
        price: 120,
        currentStock: 10,
        isActive: true,
      },
    ],
    [
      'prod-b',
      {
        id: 'prod-b',
        storeId: 'store-b',
        name: 'Amul Butter',
        price: 55,
        currentStock: 20,
        isActive: true,
      },
    ],
  ]);

  const prismaMock: any = {
    store: {
      findUnique: async ({ where }: any) =>
        where.id === 'store-a' || where.id === 'store-b'
          ? { id: where.id, name: `Store ${where.id}`, ownerPhone: '+919876543210' }
          : null,
    },
    product: {
      findMany: async ({ where }: any) =>
        Array.from(products.values()).filter(
          (p) => (!where?.storeId || p.storeId === where.storeId) && (where?.isActive === undefined || p.isActive === where.isActive)
        ),
      findFirst: async ({ where }: any) => {
        const p = products.get(where.id);
        if (!p) return null;
        if (where.storeId && p.storeId !== where.storeId) return null;
        return p;
      },
      update: async ({ where, data }: any) => {
        const existing = products.get(where.id);
        if (!existing) throw new Error('Not found');
        const updated = { ...existing, ...data };
        products.set(where.id, updated);
        return updated;
      },
      updateMany: async ({ where, data }: any) => {
        const existing = products.get(where.id);
        if (!existing || (where.storeId && existing.storeId !== where.storeId)) {
          return { count: 0 };
        }
        products.set(where.id, { ...existing, ...data });
        return { count: 1 };
      },
      count: async () => products.size,
    },
    customer: {
      findMany: async () => [],
      count: async () => 0,
    },
    sale: {
      findMany: async () => [],
      aggregate: async () => ({ _sum: { amount: 0 }, _count: 0 }),
    },
    event: {
      findMany: async () => [],
    },
    message: {
      findMany: async () => [],
    },
    storeKnowledge: {
      findMany: async () => [],
    },
  };

  const eventRouterMock: any = {
    route: async () => undefined,
  };

  const webhookHandlerMock: any = {
    verifyWebhook: (_req: any, res: any) => res.status(200).send('ok'),
    handleWebhook: (_req: any, res: any) => res.status(200).json({ ok: true }),
  };

  const app = express();
  app.use(express.json());
  const requireAuth = createAuthMiddleware({ secret: TEST_SECRET });
  app.use('/api', createAppRoutes(eventRouterMock, prismaMock, requireAuth));
  app.use('/whatsapp', createWhatsAppRoutes(webhookHandlerMock, prismaMock, eventRouterMock, requireAuth));
  app.use('/ondc', createOndcRoutes(prismaMock, eventRouterMock, requireAuth));

  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  const address = server.address();
  assert(address && typeof address !== 'string', 'Failed to bind test server');
  const port = address.port;

  const tokenStoreA = signBearerToken({ sub: 'owner-a', role: 'owner', storeId: 'store-a' }, TEST_SECRET);
  const expiredToken = signBearerToken(
    { sub: 'owner-a', role: 'owner', storeId: 'store-a', exp: Math.floor(Date.now() / 1000) - 60 },
    TEST_SECRET
  );

  try {
    // 1. Public endpoints remain accessible without auth
    const health = await sendRequest(port, 'GET', '/api/health');
    assert.strictEqual(health.status, 200, 'GET /api/health should be public');

    const templates = await sendRequest(port, 'GET', '/api/templates');
    assert.strictEqual(templates.status, 200, 'GET /api/templates should be public');

    const munimHealth = await sendRequest(port, 'GET', '/whatsapp/munim/health');
    assert.strictEqual(munimHealth.status, 200, 'GET /whatsapp/munim/health should be public');

    const ondcHealth = await sendRequest(port, 'GET', '/ondc/health');
    assert.strictEqual(ondcHealth.status, 200, 'GET /ondc/health should be public');

    // 2. Protected endpoints reject missing, malformed, and expired tokens with 401
    const protectedChecks: Array<[string, string, unknown?]> = [
      ['GET', '/api/stores/store-a/inventory'],
      ['GET', '/api/stores/store-a/low-stock'],
      ['POST', '/api/sales', { storeId: 'store-a', amount: 100, mode: 'CASH' }],
      ['PATCH', '/api/products/prod-a', { name: 'Tea' }],
      ['POST', '/api/products/prod-a/archive', {}],
      ['GET', '/api/stores/store-a/knowledge'],
      ['POST', '/api/knowledge', { storeId: 'store-a', title: 'Hours', content: '9-9' }],
      ['GET', '/whatsapp/openwa/status'],
      ['POST', '/whatsapp/openwa/send', { phone: '919999999999', message: 'hi' }],
      ['POST', '/whatsapp/munim/parse', { message: 'Ramesh 500 udhaar' }],
      ['POST', '/ondc/catalog/store-a/sync', {}],
    ];

    for (const [method, path, body] of protectedChecks) {
      const noAuth = await sendRequest(port, method, path, { body });
      assert.strictEqual(noAuth.status, 401, `${method} ${path} without auth must return 401, got ${noAuth.status}`);

      const badAuth = await sendRequest(port, method, path, { token: 'not-a-jwt', body });
      assert.strictEqual(badAuth.status, 401, `${method} ${path} with malformed token must return 401, got ${badAuth.status}`);

      const expAuth = await sendRequest(port, method, path, { token: expiredToken, body });
      assert.strictEqual(expAuth.status, 401, `${method} ${path} with expired token must return 401, got ${expAuth.status}`);
    }

    // 3. Cross-tenant storeId spoofing returns 403
    const crossProducts = await sendRequest(port, 'GET', '/api/stores/store-b/inventory', { token: tokenStoreA });
    assert.strictEqual(crossProducts.status, 403, 'Cross-tenant GET inventory must return 403');

    const crossOndc = await sendRequest(port, 'POST', '/ondc/catalog/store-b/sync', {
      token: tokenStoreA,
      body: {},
    });
    assert.strictEqual(crossOndc.status, 403, 'Cross-tenant ONDC sync must return 403');

    const crossSales = await sendRequest(port, 'POST', '/api/sales', {
      token: tokenStoreA,
      body: { storeId: 'store-b', amount: 100, mode: 'CASH' },
    });
    assert.strictEqual(crossSales.status, 403, 'Cross-tenant POST /api/sales must return 403');

    // 4. Mass assignment protection on PATCH /api/products/:id
    const massAssignStoreId = await sendRequest(port, 'PATCH', '/api/products/prod-a', {
      token: tokenStoreA,
      body: { name: 'Hack', storeId: 'store-b' },
    });
    assert.strictEqual(massAssignStoreId.status, 400, 'PATCH with storeId mass assignment must return 400');

    const massAssignStock = await sendRequest(port, 'PATCH', '/api/products/prod-a', {
      token: tokenStoreA,
      body: { currentStock: 9999 },
    });
    assert.strictEqual(massAssignStock.status, 400, 'PATCH with disallowed currentStock must return 400');

    // 5. Cross-tenant product edit/archive returns 404 (scoped to authenticated store)
    const crossEdit = await sendRequest(port, 'PATCH', '/api/products/prod-b', {
      token: tokenStoreA,
      body: { name: 'Hijacked Butter' },
    });
    assert.strictEqual(crossEdit.status, 404, 'PATCH on another store product must return 404');
    assert.strictEqual(products.get('prod-b').name, 'Amul Butter', 'Other store product must remain unchanged');

    const crossArchive = await sendRequest(port, 'POST', '/api/products/prod-b/archive', {
      token: tokenStoreA,
      body: {},
    });
    assert.strictEqual(crossArchive.status, 404, 'POST archive on another store product must return 404');
    assert.strictEqual(products.get('prod-b').isActive, true, 'Other store product must remain active');

    // 6. Valid authorized requests succeed
    const ownProducts = await sendRequest(port, 'GET', '/api/stores/store-a/inventory', { token: tokenStoreA });
    assert.strictEqual(ownProducts.status, 200, 'Authorized GET own store inventory must return 200');

    const validEdit = await sendRequest(port, 'PATCH', '/api/products/prod-a', {
      token: tokenStoreA,
      body: { name: 'Tata Tea Gold 250g', sellPrice: 145 },
    });
    assert.strictEqual(validEdit.status, 200, 'Authorized PATCH own product with allowed fields must return 200');
    assert.strictEqual(products.get('prod-a').name, 'Tata Tea Gold 250g');
    assert.strictEqual(products.get('prod-a').sellPrice, 145);

    console.log('✅ All core-engine auth & validation tests passed!');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

runTests().catch((err) => {
  console.error('❌ core-engine auth & validation tests failed:', err);
  process.exit(1);
});
