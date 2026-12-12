import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import { createAppRoutes } from '../src/api/routes/app.routes';
import type { DecodedTokenPayload } from '../src/api/middleware/auth.middleware';

async function runTests() {
  console.log('🧪 Running Core Engine Express RBAC & Tenant Isolation Tests...');

  const tokenDirectory: Record<string, DecodedTokenPayload> = {
    'tok-super-admin': { uid: 'u-sa', role: 'super_admin', status: 'active' },
    'tok-sales-rep': { uid: 'u-sr', role: 'sales_rep', status: 'active' },
    'tok-delivery-lead': { uid: 'u-dl', role: 'delivery_lead', status: 'active' },
    'tok-finance': { uid: 'u-fin', role: 'finance', status: 'active' },
    'tok-client-a': { uid: 'u-ca', role: 'client', status: 'active', shopId: 'shop-a' },
    'tok-client-b': { uid: 'u-cb', role: 'client', status: 'active', shopId: 'shop-b' },
    'tok-suspended': { uid: 'u-sus', role: 'client', status: 'suspended', shopId: 'shop-a' },
    'tok-legacy-owner': { uid: 'u-leg', role: 'owner', status: 'active', shopId: 'shop-a' },
    'tok-no-shop': { uid: 'u-ns', role: 'client', status: 'active' },
  };

  const routedEvents: any[] = [];
  const fakeEventRouter = {
    route: async (event: any) => {
      routedEvents.push(event);
    },
  } as any;

  const productsById: Record<string, { id: string; storeId: string; name: string }> = {
    'prod-a': { id: 'prod-a', storeId: 'shop-a', name: 'Tata Salt' },
    'prod-b': { id: 'prod-b', storeId: 'shop-b', name: 'Amul Milk' },
  };

  const fakePrisma = {
    product: {
      findMany: async ({ where }: any) =>
        Object.values(productsById).filter((p) => p.storeId === where?.storeId),
      findUnique: async ({ where }: any) => productsById[where?.id] ?? null,
      update: async ({ where, data }: any) => ({
        ...(productsById[where.id] || { id: where.id }),
        ...data,
      }),
    },
    knowledgeDoc: {
      findMany: async () => [],
    },
  } as any;

  const app = express();
  app.use(express.json());
  app.use(
    '/api',
    createAppRoutes(fakeEventRouter, fakePrisma, {
      verifyToken: async (token: string) => tokenDirectory[token] ?? null,
    })
  );

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  assert(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  async function req(
    method: string,
    path: string,
    token?: string,
    body?: unknown
  ): Promise<{ status: number; json: any }> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, json };
  }

  try {
    // 1. Public health & templates remain accessible
    assert.equal((await req('GET', '/api/health')).status, 200);
    assert.equal((await req('GET', '/api/templates')).status, 200);

    // 2. Unauthenticated requests fail closed with HTTP 401
    assert.equal((await req('GET', '/api/stores/shop-a/inventory')).status, 401);
    assert.equal((await req('POST', '/api/sales', undefined, { storeId: 'shop-a', amount: 100, mode: 'CASH' })).status, 401);
    assert.equal((await req('PATCH', '/api/products/prod-a', undefined, { name: 'Hacked' })).status, 401);
    assert.equal((await req('GET', '/api/stores/shop-a/inventory', 'invalid-token')).status, 401);

    // 3. Suspended or legacy-role tokens fail closed with HTTP 403
    assert.equal((await req('GET', '/api/stores/shop-a/inventory', 'tok-suspended')).status, 403);
    assert.equal((await req('GET', '/api/stores/shop-a/inventory', 'tok-legacy-owner')).status, 403);
    assert.equal((await req('GET', '/api/stores/shop-a/inventory', 'tok-no-shop')).status, 403);

    // 4. Client tenant isolation: shop-a client can access shop-a, blocked from shop-b
    assert.equal((await req('GET', '/api/stores/shop-a/inventory', 'tok-client-a')).status, 200);
    assert.equal((await req('GET', '/api/stores/shop-b/inventory', 'tok-client-a')).status, 403);

    assert.equal(
      (await req('POST', '/api/sales', 'tok-client-a', { storeId: 'shop-a', amount: 250, mode: 'CASH' })).status,
      201
    );
    assert.equal(
      (await req('POST', '/api/sales', 'tok-client-a', { storeId: 'shop-b', amount: 250, mode: 'CASH' })).status,
      403
    );

    assert.equal(
      (await req('PATCH', '/api/products/prod-a', 'tok-client-a', { name: 'Tata Salt 1kg' })).status,
      200
    );
    assert.equal(
      (await req('PATCH', '/api/products/prod-b', 'tok-client-a', { name: 'Tampered' })).status,
      403
    );

    // 5. All five canonical roles enforced per endpoint matrix
    // Read inventory allowed for all 4 internal roles + owning client
    assert.equal((await req('GET', '/api/stores/shop-b/inventory', 'tok-super-admin')).status, 200);
    assert.equal((await req('GET', '/api/stores/shop-b/inventory', 'tok-sales-rep')).status, 200);
    assert.equal((await req('GET', '/api/stores/shop-b/inventory', 'tok-delivery-lead')).status, 200);
    assert.equal((await req('GET', '/api/stores/shop-b/inventory', 'tok-finance')).status, 200);

    // Mutating sales/products blocked for sales_rep, delivery_lead, finance; allowed for super_admin
    assert.equal(
      (await req('POST', '/api/sales', 'tok-sales-rep', { storeId: 'shop-a', amount: 100, mode: 'CASH' })).status,
      403
    );
    assert.equal(
      (await req('POST', '/api/sales', 'tok-delivery-lead', { storeId: 'shop-a', amount: 100, mode: 'CASH' })).status,
      403
    );
    assert.equal(
      (await req('POST', '/api/sales', 'tok-finance', { storeId: 'shop-a', amount: 100, mode: 'CASH' })).status,
      403
    );
    assert.equal(
      (await req('POST', '/api/sales', 'tok-super-admin', { storeId: 'shop-b', amount: 100, mode: 'CASH' })).status,
      201
    );
    assert.equal(
      (await req('PATCH', '/api/products/prod-b', 'tok-finance', { name: 'No' })).status,
      403
    );
    assert.equal(
      (await req('PATCH', '/api/products/prod-b', 'tok-super-admin', { name: 'Updated By Admin' })).status,
      200
    );

    // Onboarding allowed for super_admin, sales_rep, client; blocked for delivery_lead, finance
    assert.equal(
      (await req('POST', '/api/onboard', 'tok-delivery-lead', { phone: '+919999999999' })).status,
      403
    );
    assert.equal(
      (await req('POST', '/api/onboard', 'tok-finance', { phone: '+919999999999' })).status,
      403
    );
    assert.equal(
      (await req('POST', '/api/onboard', 'tok-sales-rep', { phone: '+919999999999', name: 'New Shop' })).status,
      202
    );

    console.log('✅ All Core Engine RBAC & tenant isolation tests passed!');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

runTests().catch((err) => {
  console.error('❌ Core Engine RBAC tests failed:', err);
  process.exit(1);
});
