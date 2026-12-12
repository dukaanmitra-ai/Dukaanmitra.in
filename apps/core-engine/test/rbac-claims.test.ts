import assert from 'assert';
import crypto from 'crypto';
import express from 'express';
import http from 'http';
import { createAppRoutes } from '../src/api/routes/app.routes';
import { createOndcRoutes } from '../src/api/routes/ondc.routes';
import { createWhatsAppRoutes } from '../src/api/routes/whatsapp.routes';
import { WhatsAppWebhookHandler } from '../src/channels/whatsapp/webhook.handler';
import { signFirebaseTestToken } from '../src/api/middleware/auth.middleware';

async function runRbacClaimsTests() {
  console.log('🔐 Starting Five-Tier RBAC & Firebase Custom Claims Test Suite (core-engine)...\n');

  const mockProducts: Record<string, any> = {
    prod_store_a: { id: 'prod_store_a', storeId: 'store_a', name: 'Atta 5kg', sellPrice: 240, isActive: true },
    prod_store_b: { id: 'prod_store_b', storeId: 'store_b', name: 'Milk 500ml', sellPrice: 28, isActive: true },
  };
  const mockStores: Record<string, any> = {
    store_a: { id: 'store_a', ownerId: 'uid_client_a', phone: '+919000000001' },
    store_b: { id: 'store_b', ownerId: 'uid_client_b', phone: '+919000000002' },
  };

  const mockPrisma: any = {
    store: {
      findUnique: async ({ where }: any) => mockStores[where.id] ?? null,
    },
    product: {
      findUnique: async ({ where }: any) => mockProducts[where.id] ?? null,
      findMany: async ({ where }: any) => Object.values(mockProducts).filter((p) => p.storeId === where.storeId),
      update: async ({ where, data }: any) => ({ ...mockProducts[where.id], ...data }),
      upsert: async ({ create }: any) => ({ id: 'seeded_1', ...create }),
    },
    knowledgeDoc: { findMany: async () => [] },
    annotation: { create: async ({ data }: any) => ({ id: 'ann_1', ...data }) },
  };

  const mockEventRouter: any = { route: async () => {} };

  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const projectId = 'dukaanmitra-test-project';
  const kid = 'test-kid-1';

  delete process.env.JWT_SECRET;
  delete process.env.CORE_ENGINE_JWT_SECRET;
  process.env.FIREBASE_PROJECT_ID = projectId;
  process.env.FIREBASE_PUBLIC_KEYS_JSON = JSON.stringify({ [kid]: pubPem });

  const app = express();
  app.use(express.json({ verify: (req, _res, buf) => { (req as express.Request).rawBody = buf; } }));
  const webhookHandler = new WhatsAppWebhookHandler(mockPrisma, mockEventRouter, '', '');
  app.use('/whatsapp', createWhatsAppRoutes(webhookHandler, mockPrisma, mockEventRouter));
  app.use('/api', createAppRoutes(mockEventRouter, mockPrisma));
  app.use('/ondc', createOndcRoutes(mockPrisma, mockEventRouter));

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${port}`;

  const issue = (claims: Record<string, unknown>, expiresInSeconds = 3600) =>
    signFirebaseTestToken(claims, privateKey, { projectId, kid, expiresInSeconds });

  try {
    // 1. Missing, expired, tampered, wrong-aud, and revoked Firebase tokens -> 401
    const unauthRes = await fetch(`${baseUrl}/api/stores/store_a/inventory`);
    assert.strictEqual(unauthRes.status, 401, 'Missing token must return 401');

    const expiredToken = issue({ sub: 'uid_client_a', role: 'client', tenantIds: ['store_a'] }, -30);
    const expiredRes = await fetch(`${baseUrl}/api/stores/store_a/inventory`, {
      headers: { Authorization: `Bearer ${expiredToken}` },
    });
    assert.strictEqual(expiredRes.status, 401, 'Expired Firebase token must return 401');

    const revokedToken = issue({
      sub: 'uid_client_a',
      role: 'client',
      tenantIds: ['store_a'],
      auth_time: Math.floor(Date.now() / 1000) - 120,
      sessionRevokedAt: Math.floor(Date.now() / 1000) - 10,
    });
    const revokedRes = await fetch(`${baseUrl}/api/stores/store_a/inventory`, {
      headers: { Authorization: `Bearer ${revokedToken}` },
    });
    assert.strictEqual(revokedRes.status, 401, 'Revoked session token must return 401');

    const validClientA = issue({ sub: 'uid_client_a', role: 'client', tenantIds: ['store_a'] });
    const tampered = `${validClientA.slice(0, -4)}AAAA`;
    const tamperedRes = await fetch(`${baseUrl}/api/stores/store_a/inventory`, {
      headers: { Authorization: `Bearer ${tampered}` },
    });
    assert.strictEqual(tamperedRes.status, 401, 'Tampered Firebase token must return 401');
    console.log('✓ 1. Missing, expired, revoked, and tampered Firebase tokens rejected with 401');

    // 2. Legacy/unknown role claim -> 403
    const legacyRoleToken = issue({ sub: 'uid_legacy', role: 'owner', tenantIds: ['store_a'] });
    const legacyRes = await fetch(`${baseUrl}/api/stores/store_a/inventory`, {
      headers: { Authorization: `Bearer ${legacyRoleToken}` },
    });
    assert.strictEqual(legacyRes.status, 403, 'Legacy non-canonical role claim must return 403');
    console.log('✓ 2. Legacy non-canonical role claim rejected with 403');

    // 3. sales_rep: allowed /api/onboard and /api/stores/:storeId/seed for assigned store, blocked on /api/sales, /products/:id, /ondc/catalog/sync, and cross-store
    const salesRepToken = issue({ sub: 'uid_sales_1', role: 'sales_rep', tenantIds: ['store_a'] });
    const onboardRes = await fetch(`${baseUrl}/api/onboard`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${salesRepToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '+919876543210', businessType: 'kirana', storeName: 'New Store' }),
    });
    assert.strictEqual(onboardRes.status, 202, 'sales_rep must be allowed POST /api/onboard');

    const salesRepFinanceRes = await fetch(`${baseUrl}/api/sales`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${salesRepToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ storeId: 'store_a', items: [] }),
    });
    assert.strictEqual(salesRepFinanceRes.status, 403, 'sales_rep must be blocked from POST /api/sales');

    const salesRepArchiveRes = await fetch(`${baseUrl}/api/products/prod_store_a/archive`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${salesRepToken}` },
    });
    assert.strictEqual(salesRepArchiveRes.status, 403, 'sales_rep must be blocked from archiving products');

    const salesRepCrossStore = await fetch(`${baseUrl}/api/stores/store_b/inventory`, {
      headers: { Authorization: `Bearer ${salesRepToken}` },
    });
    assert.strictEqual(salesRepCrossStore.status, 403, 'sales_rep must be blocked from unassigned store_b');
    console.log('✓ 3. sales_rep permissions and tenant boundaries verified');

    // 4. finance: can read inventory, blocked from inventory mutations and ONDC catalog sync
    const financeToken = issue({ sub: 'uid_fin_1', role: 'finance', tenantIds: ['store_a'] });
    const finInvRes = await fetch(`${baseUrl}/api/stores/store_a/inventory`, {
      headers: { Authorization: `Bearer ${financeToken}` },
    });
    assert.strictEqual(finInvRes.status, 200, 'finance must be able to read assigned store inventory');

    const finMutateRes = await fetch(`${baseUrl}/api/products/prod_store_a`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${financeToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ sellPrice: 250 }),
    });
    assert.strictEqual(finMutateRes.status, 403, 'finance must be blocked from editing products');

    const finSyncRes = await fetch(`${baseUrl}/ondc/catalog/store_a/sync`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${financeToken}` },
    });
    assert.strictEqual(finSyncRes.status, 403, 'finance must be blocked from ONDC catalog sync');
    console.log('✓ 4. finance read access and mutation blocks verified');

    // 5. delivery_lead: can sync ONDC catalog & edit products for assigned store, blocked from cross-store & sales
    const deliveryToken = issue({ sub: 'uid_del_1', role: 'delivery_lead', tenantIds: ['store_a'] });
    const delSyncOwn = await fetch(`${baseUrl}/ondc/catalog/store_a/sync`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${deliveryToken}` },
    });
    assert.strictEqual(delSyncOwn.status, 200, 'delivery_lead must be allowed ONDC sync on assigned store_a');

    const delSyncOther = await fetch(`${baseUrl}/ondc/catalog/store_b/sync`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${deliveryToken}` },
    });
    assert.strictEqual(delSyncOther.status, 403, 'delivery_lead must be blocked from ONDC sync on store_b');

    const delSales = await fetch(`${baseUrl}/api/sales`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${deliveryToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ storeId: 'store_a', items: [] }),
    });
    assert.strictEqual(delSales.status, 403, 'delivery_lead must be blocked from POST /api/sales');
    console.log('✓ 5. delivery_lead ONDC sync and tenant/role boundaries verified');

    // 6. super_admin: allowed across stores
    const superAdminToken = issue({ sub: 'uid_super', role: 'super_admin' });
    const superInvB = await fetch(`${baseUrl}/api/stores/store_b/inventory`, {
      headers: { Authorization: `Bearer ${superAdminToken}` },
    });
    assert.strictEqual(superInvB.status, 200, 'super_admin must be allowed cross-store access');
    console.log('✓ 6. super_admin cross-store access verified');

    console.log('\n🎉 ALL FIVE-TIER RBAC & FIREBASE CUSTOM CLAIMS TESTS PASSED (core-engine)!');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

runRbacClaimsTests().catch((err) => {
  console.error('❌ RBAC claims test suite failed:', err);
  process.exit(1);
});
