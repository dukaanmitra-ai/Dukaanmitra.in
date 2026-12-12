import assert from 'assert';
import http from 'http';
import express from 'express';
import { createCanonicalRoutes } from '../src/api/routes/canonical.routes';
import { createIntegrationRoutes } from '../src/api/routes/integration.routes';
import { signActorToken } from '../src/api/middleware/auth.middleware';
import { runIdempotentBackfill } from '../scripts/backfill-canonical-db';
import { EventType, EventSource } from '../src/core/events/types';

/**
 * Transactional in-memory Prisma adapter implementing the exact PrismaClient
 * subset used by canonical.routes.ts and backfill-canonical-db.ts so the full
 * Express HTTP stack, RBAC middleware, Zod schemas, and $transaction rollback
 * semantics run deterministically in CI without external DB provisioning.
 */
function createInMemoryPrisma() {
  let idSeq = 1;
  const cuid = (prefix: string) => `${prefix}_${String(idSeq++).padStart(6, '0')}`;

  interface State {
    stores: any[];
    customers: any[];
    products: any[];
    sales: any[];
    saleItems: any[];
    stockMovements: any[];
    knowledgeDocs: any[];
    auditLogs: any[];
  }

  let state: State = {
    stores: [],
    customers: [],
    products: [],
    sales: [],
    saleItems: [],
    stockMovements: [],
    knowledgeDocs: [],
    auditLogs: [],
  };

  const matchesWhere = (row: any, where: any = {}) =>
    Object.entries(where).every(([k, v]) => {
      if (v === undefined) return true;
      return row[k] === v;
    });

  const makeClient = (getState: () => State): any => {
    const client: any = {
      store: {
        findMany: async ({ where }: any = {}) =>
          getState().stores.filter((r) => matchesWhere(r, where)),
        findUnique: async ({ where }: any) =>
          getState().stores.find((r) => (where.id ? r.id === where.id : r.phone === where.phone)) ?? null,
        create: async ({ data }: any) => {
          const rec = { id: cuid('store'), isActive: true, createdAt: new Date(), updatedAt: new Date(), ...data };
          getState().stores.push(rec);
          return rec;
        },
        update: async ({ where, data }: any) => {
          const rec = getState().stores.find((r) => r.id === where.id);
          if (!rec) throw new Error('Store not found');
          Object.assign(rec, data, { updatedAt: new Date() });
          return rec;
        },
      },
      customer: {
        findMany: async ({ where }: any = {}) =>
          getState().customers.filter((r) => matchesWhere(r, where)),
        findUnique: async ({ where }: any) =>
          getState().customers.find((r) => (where.id ? r.id === where.id : r.phone === where.phone)) ?? null,
        findFirst: async ({ where }: any) =>
          getState().customers.find((r) => matchesWhere(r, where)) ?? null,
        create: async ({ data }: any) => {
          const rec = {
            id: cuid('cust'),
            balance: 0,
            totalSales: 0,
            totalOrders: 0,
            averageOrderValue: 0,
            status: 'active',
            isActive: true,
            createdAt: new Date(),
            updatedAt: new Date(),
            ...data,
          };
          getState().customers.push(rec);
          return rec;
        },
        update: async ({ where, data }: any) => {
          const rec = getState().customers.find((r) => r.id === where.id);
          if (!rec) throw new Error('Customer not found');
          const next = { ...data };
          if (next.balance && typeof next.balance === 'object' && 'increment' in next.balance) {
            rec.balance = Number((rec.balance + next.balance.increment).toFixed(2));
            delete next.balance;
          }
          Object.assign(rec, next, { updatedAt: new Date() });
          return rec;
        },
      },
      product: {
        findMany: async ({ where }: any = {}) =>
          getState().products.filter((r) => matchesWhere(r, where)),
        findUnique: async ({ where }: any) => {
          if (where.id) return getState().products.find((r) => r.id === where.id) ?? null;
          if (where.storeId_sku) {
            return (
              getState().products.find(
                (r) => r.storeId === where.storeId_sku.storeId && r.sku === where.storeId_sku.sku
              ) ?? null
            );
          }
          return null;
        },
        findFirst: async ({ where }: any) =>
          getState().products.find((r) => matchesWhere(r, where)) ?? null,
        create: async ({ data }: any) => {
          const rec = {
            id: cuid('prod'),
            unit: 'pcs',
            packSize: 1,
            costPrice: 0,
            sellPrice: 0,
            taxRate: 0,
            openingStock: 0,
            currentStock: 0,
            lowStockAlert: 5,
            isService: false,
            isActive: true,
            createdAt: new Date(),
            updatedAt: new Date(),
            ...data,
          };
          getState().products.push(rec);
          return rec;
        },
        update: async ({ where, data }: any) => {
          const rec = getState().products.find((r) => r.id === where.id);
          if (!rec) throw new Error('Product not found');
          const next = { ...data };
          if (next.currentStock && typeof next.currentStock === 'object' && 'increment' in next.currentStock) {
            rec.currentStock += next.currentStock.increment;
            delete next.currentStock;
          }
          Object.assign(rec, next, { updatedAt: new Date() });
          return rec;
        },
      },
      sale: {
        findMany: async ({ where, include, take }: any = {}) => {
          let rows = getState().sales.filter((r) => matchesWhere(r, where));
          if (take) rows = rows.slice(0, take);
          return rows.map((r) => ({
            ...r,
            ...(include?.items ? { items: getState().saleItems.filter((i) => i.saleId === r.id) } : {}),
            ...(include?.customer ? { customer: getState().customers.find((c) => c.id === r.customerId) ?? null } : {}),
          }));
        },
        create: async ({ data }: any) => {
          const rec = { id: cuid('sale'), createdAt: new Date(), ...data };
          getState().sales.push(rec);
          return rec;
        },
      },
      saleItem: {
        create: async ({ data }: any) => {
          const rec = { id: cuid('sitem'), ...data };
          getState().saleItems.push(rec);
          return rec;
        },
      },
      stockMovement: {
        findMany: async ({ where, take }: any = {}) => {
          const rows = getState().stockMovements.filter((r) => matchesWhere(r, where));
          return take ? rows.slice(0, take) : rows;
        },
        create: async ({ data }: any) => {
          const rec = { id: cuid('smov'), createdAt: new Date(), ...data };
          getState().stockMovements.push(rec);
          return rec;
        },
      },
      knowledgeDoc: {
        findMany: async ({ where }: any = {}) =>
          getState().knowledgeDocs.filter((r) => matchesWhere(r, where)),
        create: async ({ data }: any) => {
          const rec = { id: cuid('kdoc'), tags: [], createdAt: new Date(), updatedAt: new Date(), ...data };
          getState().knowledgeDocs.push(rec);
          return rec;
        },
      },
      auditLog: {
        findMany: async ({ where, take }: any = {}) => {
          const rows = getState().auditLogs.filter((r) => matchesWhere(r, where));
          return take ? rows.slice(0, take) : rows;
        },
        create: async ({ data }: any) => {
          const rec = { id: cuid('audit'), createdAt: new Date(), ...data };
          getState().auditLogs.push(rec);
          return rec;
        },
      },
      $transaction: async (fn: (tx: any) => Promise<any>) => {
        const snapshot = structuredClone(state);
        try {
          return await fn(makeClient(() => state));
        } catch (err) {
          state = snapshot;
          throw err;
        }
      },
    };
    return client;
  };

  return makeClient(() => state);
}

async function req(
  baseUrl: string,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {}
): Promise<{ status: number; data: any }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function runTests() {
  console.log('🧪 Starting Canonical PostgreSQL REST API Integration Test Suite...\n');

  const prisma = createInMemoryPrisma();
  const routedEvents: any[] = [];
  const mockEventRouter: any = {
    route: async (ev: any) => {
      routedEvents.push(ev);
    },
  };

  const app = express();
  app.use(express.json());
  app.use('/api/v1/integration', createIntegrationRoutes(mockEventRouter));
  app.use('/api/v1', createCanonicalRoutes(prisma, mockEventRouter));

  const server: http.Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const headersFor = (role: string, actorId = 'actor-1', storeId?: string) => ({
    'X-API-Key': 'dev-core-engine-key',
    'X-Actor-Id': actorId,
    'X-Actor-Role': role,
    ...(storeId ? { 'X-Store-Id': storeId } : {}),
  });

  try {
    // 1. Authentication & Five-Tier RBAC Enforcement
    console.log('1️⃣ Verifying Authentication (401) & Five-Tier RBAC (403)...');
    const unauth = await req(baseUrl, 'GET', '/api/v1/stores');
    assert.strictEqual(unauth.status, 401, 'Unauthenticated request must return 401');

    const viewerCreateStore = await req(
      baseUrl,
      'POST',
      '/api/v1/stores',
      { name: 'Unauthorized Store', phone: '+919000000001' },
      headersFor('VIEWER')
    );
    assert.strictEqual(viewerCreateStore.status, 403, 'VIEWER must not create stores');

    const staffCreateStore = await req(
      baseUrl,
      'POST',
      '/api/v1/stores',
      { name: 'Staff Store', phone: '+919000000002' },
      headersFor('STAFF')
    );
    assert.strictEqual(staffCreateStore.status, 403, 'STAFF must not create stores');

    // Create canonical store as STORE_OWNER using signed HMAC Bearer token
    const ownerToken = signActorToken({ actorId: 'owner-1', role: 'STORE_OWNER' });
    const storeRes = await req(
      baseUrl,
      'POST',
      '/api/v1/stores',
      { name: 'Sharma Kirana Store', phone: '+919876543210', type: 'retail' },
      { Authorization: `Bearer ${ownerToken}` }
    );
    assert.strictEqual(storeRes.status, 201, 'STORE_OWNER with signed bearer token should create store');
    const storeId = storeRes.data.store.id;
    assert(storeId.startsWith('store_'), 'Store ID should be canonical');

    // Store scoping check: actor bound to another store gets 403
    const wrongStore = await req(
      baseUrl,
      'GET',
      `/api/v1/stores/${storeId}`,
      undefined,
      headersFor('STORE_OWNER', 'owner-2', 'other_store_id')
    );
    assert.strictEqual(wrongStore.status, 403, 'Actor scoped to another store must receive 403');
    console.log('   ✓ 401 unauthenticated, 403 RBAC role matrix, and store-scoping verified');

    // 2. Strict Payload Validation
    console.log('\n2️⃣ Verifying Strict Zod Payload Validation (400)...');
    const badProduct = await req(
      baseUrl,
      'POST',
      `/api/v1/stores/${storeId}/products`,
      { name: '', openingStock: -5 },
      headersFor('STAFF', 'staff-1', storeId)
    );
    assert.strictEqual(badProduct.status, 400, 'Invalid product payload must return 400');

    const prodRes = await req(
      baseUrl,
      'POST',
      `/api/v1/stores/${storeId}/products`,
      { name: 'Aashirvaad Atta 5kg', sku: 'ATTA-5KG', unit: 'bag', sellPrice: 250, costPrice: 210, openingStock: 10, lowStockAlert: 3 },
      headersFor('STAFF', 'staff-1', storeId)
    );
    assert.strictEqual(prodRes.status, 201, 'STAFF should create valid product');
    const productId = prodRes.data.product.id;

    // Disallow direct currentStock mutation via PATCH
    const directStockPatch = await req(
      baseUrl,
      'PATCH',
      `/api/v1/stores/${storeId}/products/${productId}`,
      { currentStock: 999 },
      headersFor('STORE_MANAGER', 'mgr-1', storeId)
    );
    assert.strictEqual(directStockPatch.status, 400, 'Direct currentStock edit via PATCH must be rejected');

    // Negative ledger amount rejected
    const badLedger = await req(
      baseUrl,
      'POST',
      `/api/v1/stores/${storeId}/ledger`,
      { type: 'UDHAAR', amount: -100, customerPhone: '9876543211' },
      headersFor('STAFF', 'staff-1', storeId)
    );
    assert.strictEqual(badLedger.status, 400, 'Negative ledger amount must return 400');
    console.log('   ✓ Zod schema validation and ledger-preserving stock guards verified');

    // 3. Transactional Consistency & Cross-Surface Read Consistency
    console.log('\n3️⃣ Verifying Transactional Consistency Across dukaan-in-next, mitra-os-web, ai-services & Dukaanmitra.in_App...');

    // Surface A (dukaan-in-next): Record a credit sale (UDHAAR) of 2 bags of Atta (₹500)
    const udhaarRes = await req(
      baseUrl,
      'POST',
      `/api/v1/stores/${storeId}/ledger`,
      {
        type: 'UDHAAR',
        amount: 500,
        mode: 'UDHAAR',
        source: 'APP',
        customerPhone: '9876500001',
        customerName: 'Ravi Kumar',
        note: '2x Aashirvaad Atta 5kg',
        items: [{ productId, quantity: 2, unitPrice: 250 }],
      },
      headersFor('STORE_OWNER', 'dukaan-in-next-user', storeId)
    );
    assert.strictEqual(udhaarRes.status, 201, 'Transactional UDHAAR sale should succeed');
    assert.strictEqual(udhaarRes.data.customer.balance, 500, 'Customer udhaar balance must be ₹500');

    // Surface B (mitra-os-web): Reads summary, customers, and ledger — must see exact same data
    const summaryRes = await req(baseUrl, 'GET', `/api/v1/stores/${storeId}/summary`, undefined, headersFor('VIEWER', 'mitra-os-web', storeId));
    assert.strictEqual(summaryRes.status, 200);
    assert.strictEqual(summaryRes.data.summary.totalSales, 500);
    assert.strictEqual(summaryRes.data.summary.totalUdhaar, 500);
    assert.strictEqual(summaryRes.data.summary.totalUnits, 8, 'Stock must be decremented from 10 to 8');

    // Surface C (ai-services): Staff adjusts stock (+5) with actor identity & role
    const stockMoveRes = await req(
      baseUrl,
      'POST',
      `/api/v1/stores/${storeId}/stock-movements`,
      { productId, type: 'PURCHASE_IN', quantity: 5, source: 'AI', note: 'Restock via AI command' },
      headersFor('STAFF', 'ai-staff-42', storeId)
    );
    assert.strictEqual(stockMoveRes.status, 201);
    assert.strictEqual(stockMoveRes.data.product.currentStock, 13, 'Stock must now be 13');

    // Negative stock movement must be rejected
    const negStock = await req(
      baseUrl,
      'POST',
      `/api/v1/stores/${storeId}/stock-movements`,
      { productId, type: 'ADJUSTMENT', quantity: -50, source: 'AI' },
      headersFor('STAFF', 'ai-staff-42', storeId)
    );
    assert.strictEqual(negStock.status, 400, 'Movement resulting in negative stock must be rejected');

    // Surface D (Dukaanmitra.in_App): Records ₹200 udhaar payment -> balance drops from 500 to 300
    const paymentRes = await req(
      baseUrl,
      'POST',
      `/api/v1/stores/${storeId}/payments`,
      { amount: 200, mode: 'UPI', source: 'APP', customerPhone: '9876500001', note: 'Partial payment' },
      headersFor('STORE_OWNER', 'app-user', storeId)
    );
    assert.strictEqual(paymentRes.status, 201);
    assert.strictEqual(paymentRes.data.customer.balance, 300, 'Customer udhaar balance must drop to ₹300');

    // Rollback check: Sale requesting 999 units fails atomically without altering customer balance or stock
    const failedSale = await req(
      baseUrl,
      'POST',
      `/api/v1/stores/${storeId}/ledger`,
      {
        type: 'UDHAAR',
        amount: 99900,
        mode: 'UDHAAR',
        customerPhone: '9876500001',
        items: [{ productId, quantity: 999, unitPrice: 100 }],
      },
      headersFor('STAFF', 'staff-1', storeId)
    );
    assert.strictEqual(failedSale.status, 400, 'Insufficient stock sale must fail with 400');

    const custAfterRollback = await req(baseUrl, 'GET', `/api/v1/stores/${storeId}/customers`, undefined, headersFor('VIEWER', 'viewer-1', storeId));
    assert.strictEqual(custAfterRollback.data.customers[0].balance, 300, 'Customer balance must remain ₹300 after rolled-back transaction');

    const auditRes = await req(baseUrl, 'GET', `/api/v1/stores/${storeId}/audit`, undefined, headersFor('STORE_MANAGER', 'mgr-1', storeId));
    assert.strictEqual(auditRes.status, 200);
    assert(auditRes.data.logs.length >= 4, 'Audit log must capture all canonical writes');
    console.log('   ✓ Cross-surface read consistency, atomic rollback, and append-only audit trail verified');

    // 4. Authenticated Integration Event Endpoint
    console.log('\n4️⃣ Verifying Authenticated /api/v1/integration/events Endpoint...');
    const unauthEvent = await req(baseUrl, 'POST', '/api/v1/integration/events', {
      type: EventType.KNOWLEDGE_CAPTURED,
      payload: { storeId, title: 'test' },
    });
    assert.strictEqual(unauthEvent.status, 401, 'Integration events must reject unauthenticated callers');

    const viewerEvent = await req(
      baseUrl,
      'POST',
      '/api/v1/integration/events',
      { type: EventType.KNOWLEDGE_CAPTURED, payload: { storeId, title: 'test' } },
      headersFor('VIEWER')
    );
    assert.strictEqual(viewerEvent.status, 403, 'VIEWER must not emit integration events');

    const validEvent = await req(
      baseUrl,
      'POST',
      '/api/v1/integration/events',
      { type: EventType.KNOWLEDGE_CAPTURED, source: EventSource.SYSTEM, payload: { storeId, title: 'Policy note' } },
      headersFor('STAFF', 'dukaan-in-next-ingest', storeId)
    );
    assert.strictEqual(validEvent.status, 202, 'Authenticated STAFF event should be accepted');
    assert.strictEqual(routedEvents.length, 1);
    console.log('   ✓ Authenticated integration event ingestion verified');

    // 5. Idempotent Backfill Script Verification
    console.log('\n5️⃣ Verifying Idempotent Backfill Script (Firestore + SQLite + Drizzle -> Canonical DB)...');
    const backfillPrisma = createInMemoryPrisma();
    const legacyBundle = {
      stores: [
        { legacyId: 'fs_shop_1', source: 'firestore' as const, name: 'Legacy Kirana', phone: '+919111111111', type: 'retail' },
        { legacyId: 'sq_biz_1', source: 'sqlite' as const, name: 'AI Pharmacy', phone: '+919222222222', type: 'pharmacy' },
      ],
      customers: [
        { legacyId: 'fs_cust_1', storeLegacyId: 'fs_shop_1', source: 'firestore' as const, phone: '9800000001', name: 'Suresh', balance: 450 },
      ],
      products: [
        { legacyId: 'sq_prod_1', storeLegacyId: 'sq_biz_1', source: 'sqlite' as const, sku: 'PARA-500', name: 'Paracetamol 500mg', currentStock: 25, sellPrice: 30 },
      ],
      ledger: [
        { legacyId: 'dr_tx_1', storeLegacyId: 'fs_shop_1', customerPhone: '9800000001', customerName: 'Suresh', source: 'drizzle' as const, type: 'UDHAAR' as const, amount: 450, note: 'Legacy udhaar' },
      ],
      stockMovements: [
        { legacyId: 'sq_sm_1', storeLegacyId: 'sq_biz_1', productLegacyId: 'sq_prod_1', source: 'sqlite' as const, type: 'OPENING' as const, quantity: 25, balance: 25, note: 'Opening' },
      ],
    };

    const firstRun = await runIdempotentBackfill(backfillPrisma, legacyBundle);
    assert.strictEqual(firstRun.storesCreated, 2);
    assert.strictEqual(firstRun.customersCreated, 1);
    assert.strictEqual(firstRun.productsCreated, 1);
    assert.strictEqual(firstRun.ledgerCreated, 1);
    assert.strictEqual(firstRun.movementsCreated, 1);

    const secondRun = await runIdempotentBackfill(backfillPrisma, legacyBundle);
    assert.strictEqual(secondRun.storesCreated, 0, 'Re-run must create 0 duplicate stores');
    assert.strictEqual(secondRun.customersCreated, 0, 'Re-run must create 0 duplicate customers');
    assert.strictEqual(secondRun.productsCreated, 0, 'Re-run must create 0 duplicate products');
    assert.strictEqual(secondRun.ledgerCreated, 0, 'Re-run must create 0 duplicate ledger entries');
    assert.strictEqual(secondRun.movementsCreated, 0, 'Re-run must create 0 duplicate stock movements');
    assert.strictEqual(secondRun.storesSkipped, 2);
    assert.strictEqual(secondRun.ledgerSkipped, 1);
    console.log('   ✓ Backfill script idempotency verified (0 duplicates on re-run)');

    console.log('\n🎉 ALL CANONICAL POSTGRESQL REST API & CROSS-SURFACE INTEGRATION TESTS PASSED!\n');
  } finally {
    server.close();
  }
}

runTests().catch((err) => {
  console.error('❌ Canonical API integration tests failed:', err);
  process.exit(1);
});
