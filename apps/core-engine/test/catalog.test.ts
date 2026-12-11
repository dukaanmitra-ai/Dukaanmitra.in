import assert from 'assert';
import express from 'express';
import http from 'http';
import { CatalogService } from '../src/core/services/catalog.service';
import { createCatalogRoutes } from '../src/api/routes/catalog.routes';
import { DEFAULT_PLANS_CATALOG } from '../src/core/catalog/catalog.defaults';

async function runTests() {
  console.log('🧪 Running Runtime Catalog Service Tests...');

  const catalogService = new CatalogService();
  const app = express();
  app.use(express.json());
  app.use('/api/catalog', createCatalogRoutes(catalogService));

  const server: http.Server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });

  const addr = server.address();
  assert(addr && typeof addr !== 'string', 'Server address should be bound');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Seeded plans endpoint returns canonical 3 tiers + ETag
    const plansRes = await fetch(`${baseUrl}/api/catalog/plans`);
    assert.strictEqual(plansRes.status, 200);
    const etag = plansRes.headers.get('etag');
    assert(etag && etag.includes('plans-v1'), `Expected versioned ETag, got ${etag}`);
    const plansBody: any = await plansRes.json();
    assert.strictEqual(plansBody.success, true);
    assert.strictEqual(plansBody.version, 1);
    assert.deepStrictEqual(
      plansBody.data.plans.map((p: any) => ({ id: p.id, name: p.name, priceInr: p.priceInr })),
      [
        { id: 'khata-basic', name: 'Khata Basic', priceInr: 0 },
        { id: 'merchant-pro', name: 'Merchant Pro', priceInr: 299 },
        { id: 'growth-supply', name: 'Growth + Supply', priceInr: 899 },
      ]
    );

    // 2. If-None-Match returns 304 Not Modified
    const cachedRes = await fetch(`${baseUrl}/api/catalog/plans`, {
      headers: { 'If-None-Match': etag! },
    });
    assert.strictEqual(cachedRes.status, 304);

    // 3. Single plan lookup resolves known plan and rejects unknown planId
    const proRes = await fetch(`${baseUrl}/api/catalog/plans/merchant-pro`);
    assert.strictEqual(proRes.status, 200);
    const proBody: any = await proRes.json();
    assert.strictEqual(proBody.plan.priceInr, 299);
    assert.strictEqual(proBody.plan.currency, 'INR');

    const unknownRes = await fetch(`${baseUrl}/api/catalog/plans/non-existent-plan`);
    assert.strictEqual(unknownRes.status, 404);

    // 4. Brand-copy endpoint returns canonical D monogram, DukaanMitra, and zero JanSunwai
    const brandRes = await fetch(`${baseUrl}/api/catalog/brand-copy`);
    assert.strictEqual(brandRes.status, 200);
    const brandBody: any = await brandRes.json();
    assert.strictEqual(brandBody.data.brand.monogram, 'D');
    assert.strictEqual(brandBody.data.brand.wordmark, 'DukaanMitra');
    assert(!JSON.stringify(brandBody).includes('JanSunwai'), 'Brand copy must not contain JanSunwai');

    // 5. Unauthenticated / non-superadmin writes are rejected
    const forbiddenRes = await fetch(`${baseUrl}/api/catalog/plans`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Role': 'merchant',
        Authorization: 'Bearer test-token',
      },
      body: JSON.stringify({ data: DEFAULT_PLANS_CATALOG, summary: 'Unauthorized edit' }),
    });
    assert.strictEqual(forbiddenRes.status, 403);

    const noTokenRes = await fetch(`${baseUrl}/api/catalog/plans`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Role': 'superadmin',
      },
      body: JSON.stringify({ data: DEFAULT_PLANS_CATALOG, summary: 'Missing token' }),
    });
    assert.strictEqual(noTokenRes.status, 401);

    // 6. Schema validation rejects zero or negative paid prices
    const invalidPaidPlans = JSON.parse(JSON.stringify(DEFAULT_PLANS_CATALOG));
    invalidPaidPlans.plans[1].priceInr = 0; // Paid plan with ₹0 must fail
    const invalidRes = await fetch(`${baseUrl}/api/catalog/plans`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Role': 'superadmin',
        'X-Admin-Id': 'usr_admin_1',
        'X-Admin-Email': 'admin@dukaanmitra.in',
        Authorization: 'Bearer superadmin-test-token',
      },
      body: JSON.stringify({ data: invalidPaidPlans, summary: 'Invalid zero paid price' }),
    });
    assert.strictEqual(invalidRes.status, 400);

    // 7. Valid superadmin update increments version, rotates ETag, invalidates cache, and writes audit log
    const updatedPlans = JSON.parse(JSON.stringify(DEFAULT_PLANS_CATALOG));
    updatedPlans.trialPolicy.trialDays = 21;
    updatedPlans.plans[1].priceInr = 349;
    updatedPlans.plans[1].priceLabel = '₹349/mo';
    updatedPlans.plans[1].shortLabel = '₹349/mo';

    const putRes = await fetch(`${baseUrl}/api/catalog/plans`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Role': 'superadmin',
        'X-Admin-Id': 'usr_admin_1',
        'X-Admin-Email': 'admin@dukaanmitra.in',
        Authorization: 'Bearer superadmin-test-token',
      },
      body: JSON.stringify({
        data: updatedPlans,
        summary: 'Updated Merchant Pro to ₹349/mo and 21-day trial',
      }),
    });
    assert.strictEqual(putRes.status, 200);
    const putBody: any = await putRes.json();
    assert.strictEqual(putBody.version, 2);
    assert.notStrictEqual(putBody.etag, etag);

    // Re-read returns updated data immediately (cache invalidated)
    const afterUpdateRes = await fetch(`${baseUrl}/api/catalog/plans/merchant-pro`);
    const afterUpdateBody: any = await afterUpdateRes.json();
    assert.strictEqual(afterUpdateBody.plan.priceInr, 349);

    // Audit log recorded the change
    const auditRes = await fetch(`${baseUrl}/api/catalog/audit-logs`, {
      headers: {
        'X-Admin-Role': 'superadmin',
        Authorization: 'Bearer superadmin-test-token',
      },
    });
    assert.strictEqual(auditRes.status, 200);
    const auditBody: any = await auditRes.json();
    assert.strictEqual(auditBody.logs.length, 1);
    assert.strictEqual(auditBody.logs[0].previousVersion, 1);
    assert.strictEqual(auditBody.logs[0].newVersion, 2);
    assert.strictEqual(auditBody.logs[0].actorEmail, 'admin@dukaanmitra.in');

    console.log('✅ All Runtime Catalog Service tests passed!');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

runTests().catch((err) => {
  console.error('❌ Catalog tests failed:', err);
  process.exit(1);
});
