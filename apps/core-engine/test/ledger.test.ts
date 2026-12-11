import assert from 'assert';
import { Prisma, PrismaClient } from '@prisma/client';
import { LedgerService, InsufficientStockError } from '../src/core/services/ledger.service';
import { OndcService } from '../src/core/integration/ondc.service';
import { CustomerIntelligenceAgent } from '../src/core/agents/customer-intelligence.agent';
import { InventoryAgent } from '../src/core/agents/inventory.agent';
import { SyncService } from '../src/core/integration/sync.service';
import { EventType, EventSource, BaseEvent } from '../src/core/events/types';

async function runUnitChecks() {
  console.log('1️⃣ Running unit checks for ONDC error propagation and SyncService Decimal serialization...');

  // A. Simulating a database error in OndcService.handleConfirm MUST fail instead of returning Accepted
  const failingPrisma: any = {
    $transaction: async () => {
      throw new Error('Simulated PostgreSQL connection loss');
    },
  };
  const failingOndc = new OndcService(failingPrisma);
  let threw = false;
  try {
    await failingOndc.handleConfirm({
      context: {
        domain: 'nic2004:52110',
        country: 'IND',
        city: 'std:011',
        action: 'confirm',
        core_version: '1.2.0',
        bap_id: 'buyerapp.ondc.org',
        bap_uri: 'https://buyerapp.ondc.org/protocol/v1',
        bpp_id: 'bpp.dukaanmitra.in',
        bpp_uri: 'https://api.dukaanmitra.in/ondc',
        transaction_id: 'txn_fail_001',
        message_id: 'msg_fail_001',
        timestamp: new Date().toISOString(),
      },
      message: {
        order: {
          provider: { id: 'dm_kirana_central_01' },
          items: [{ id: 'sku_atta_5kg', quantity: { count: 1 } }],
          billing: { name: 'Test Buyer', phone: '+919900001111', address: { city: 'Delhi', area_code: '110001' } },
          fulfillments: [{ id: 'ful_1', type: 'Delivery', end: { location: { gps: '28.6,77.2' }, contact: { phone: '+919900001111' } } }],
          payment: { type: 'ON-ORDER', status: 'PAID' },
        },
      },
    });
  } catch (err: any) {
    threw = true;
    assert(err.message.includes('Simulated PostgreSQL connection loss'), 'Expected DB error to propagate');
  }
  assert.strictEqual(threw, true, 'OndcService.handleConfirm must throw on database error instead of returning Accepted');
  console.log('   ✓ OndcService.handleConfirm propagates DB errors instead of swallowing them');

  // B. SyncService converts Prisma.Decimal columns to JS numbers
  const syncedCustomers: any[] = [];
  const syncedSales: any[] = [];
  const mockSyncPrisma: any = {
    customer: {
      findMany: async () => [
        {
          id: 'cust_1',
          phone: '+919876543210',
          name: 'Asha',
          totalSales: new Prisma.Decimal('1234.56'),
          totalOrders: 4,
          lastOrderAt: new Date('2026-10-01T10:00:00Z'),
          preferredMode: 'UPI',
          averageOrderValue: new Prisma.Decimal('308.64'),
        },
      ],
    },
    sale: {
      findMany: async () => [
        {
          id: 'sale_1',
          customerId: 'cust_1',
          amount: new Prisma.Decimal('450.25'),
          mode: 'UPI',
          source: 'ONDC',
          confidence: 1.0,
          eventId: null,
          createdAt: new Date('2026-10-01T10:00:00Z'),
        },
      ],
    },
    event: {
      findMany: async () => [],
    },
  };
  const mockBaazarSync: any = {
    syncCustomer: async (c: any) => syncedCustomers.push(c),
    syncSale: async (s: any) => syncedSales.push(s),
    publishEvent: async () => {},
  };
  const syncService = new SyncService(mockSyncPrisma, mockBaazarSync);
  const syncResult = await syncService.syncRecentData(10);
  assert.strictEqual(syncResult.errors.length, 0);
  assert.strictEqual(typeof syncedCustomers[0].totalSales, 'number');
  assert.strictEqual(syncedCustomers[0].totalSales, 1234.56);
  assert.strictEqual(typeof syncedCustomers[0].averageOrderValue, 'number');
  assert.strictEqual(syncedCustomers[0].averageOrderValue, 308.64);
  assert.strictEqual(typeof syncedSales[0].amount, 'number');
  assert.strictEqual(syncedSales[0].amount, 450.25);
  console.log('   ✓ SyncService serializes Prisma.Decimal monetary fields as backward-compatible numbers');
}

async function runPostgresIntegrationTests() {
  if (!process.env.DATABASE_URL) {
    console.log('ℹ️  DATABASE_URL not set; skipping live PostgreSQL integration tests.');
    return;
  }

  console.log('\n2️⃣ Running live PostgreSQL transactional ledger integration tests...');
  const prisma = new PrismaClient();
  const ledger = new LedgerService(prisma);
  const routedEvents: BaseEvent[] = [];
  const spyEventRouter: any = {
    route: async (evt: BaseEvent) => {
      routedEvents.push(evt);
    },
  };

  try {
    // Verify NUMERIC(14,2) and NUMERIC(14,3) columns in PostgreSQL schema
    const columns = await prisma.$queryRaw<
      Array<{ table_name: string; column_name: string; data_type: string; numeric_precision: number; numeric_scale: number }>
    >`
      SELECT table_name, column_name, data_type, numeric_precision, numeric_scale
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND (
          (table_name = 'Customer' AND column_name IN ('totalSales', 'averageOrderValue')) OR
          (table_name = 'Sale' AND column_name = 'amount') OR
          (table_name = 'SaleItem' AND column_name IN ('quantity', 'unitPrice', 'lineTotal')) OR
          (table_name = 'Product' AND column_name IN ('packSize', 'costPrice', 'sellPrice', 'taxRate', 'openingStock', 'currentStock', 'lowStockAlert')) OR
          (table_name = 'StockMovement' AND column_name IN ('quantity', 'balance'))
        )
    `;

    assert.strictEqual(columns.length, 15, `Expected 15 NUMERIC columns, got ${columns.length}`);
    for (const col of columns) {
      assert.strictEqual(col.data_type, 'numeric', `${col.table_name}.${col.column_name} must be numeric`);
      const expectedScale = ['quantity', 'balance', 'packSize', 'openingStock', 'currentStock', 'lowStockAlert'].includes(col.column_name) ? 3 : 2;
      assert.strictEqual(col.numeric_precision, 14, `${col.table_name}.${col.column_name} precision must be 14`);
      assert.strictEqual(col.numeric_scale, expectedScale, `${col.table_name}.${col.column_name} scale must be ${expectedScale}`);
    }
    console.log('   ✓ Verified all 15 money (NUMERIC(14,2)) and stock (NUMERIC(14,3)) columns in PostgreSQL');

    // Clean test data
    const runTag = `test_${Date.now()}`;
    const store = await prisma.store.create({
      data: {
        id: `store_${runTag}`,
        name: 'Ledger Test Kirana',
        phone: `+918800${String(Date.now()).slice(-6)}`,
      },
    });

    const atta = await ledger.createProduct(store.id, {
      sku: 'sku_atta_5kg',
      name: 'Aashirvaad Atta 5kg',
      sellPrice: 235.0,
      openingStock: 10,
      lowStockAlert: 3,
    });

    const oil = await ledger.createProduct(store.id, {
      sku: 'sku_oil_1l',
      name: 'Fortune Mustard Oil 1L',
      sellPrice: 145.0,
      openingStock: 8,
      lowStockAlert: 2,
    });

    const serviceItem = await ledger.createProduct(store.id, {
      sku: 'svc_delivery',
      name: 'Home Delivery Service',
      sellPrice: 25.0,
      openingStock: 0,
      isService: true,
    });

    // ─── Test A: ONDC handleConfirm creates 1 Sale, 1 Customer increment, SaleItems, StockMovements, and no SALE_ADD ───
    const ondcService = new OndcService(prisma, spyEventRouter, ledger);
    const ondcPhone = `+919100${String(Date.now()).slice(-6)}`;
    const ondcReq = {
      context: {
        domain: 'nic2004:52110',
        country: 'IND',
        city: 'std:011',
        action: 'confirm' as const,
        core_version: '1.2.0',
        bap_id: 'buyerapp.ondc.org',
        bap_uri: 'https://buyerapp.ondc.org/protocol/v1',
        bpp_id: 'bpp.dukaanmitra.in',
        bpp_uri: 'https://api.dukaanmitra.in/ondc',
        transaction_id: `txn_${runTag}`,
        message_id: `msg_${runTag}`,
        timestamp: new Date().toISOString(),
      },
      message: {
        order: {
          provider: { id: store.id },
          items: [
            { id: 'sku_atta_5kg', quantity: { count: 2 } },
            { id: 'sku_oil_1l', quantity: { count: 1 } },
          ],
          billing: { name: 'Priya Verma', phone: ondcPhone, address: { city: 'New Delhi', area_code: '110001' } },
          fulfillments: [{ id: 'ful_1', type: 'Delivery', end: { location: { gps: '28.61,77.20' }, contact: { phone: ondcPhone } } }],
          payment: { type: 'ON-ORDER' as const, status: 'PAID' as const },
        },
      },
    };

    const confirm1 = await ondcService.handleConfirm(ondcReq);
    assert.strictEqual(confirm1.message.order.state, 'Accepted');
    // Replay the exact same ONDC confirm — must be deduplicated by externalOrderId
    const confirm2 = await ondcService.handleConfirm(ondcReq);
    assert.strictEqual(confirm2.message.order.id, confirm1.message.order.id);

    const ondcSales = await prisma.sale.findMany({
      where: { externalOrderId: confirm1.message.order.id },
      include: { items: true },
    });
    assert.strictEqual(ondcSales.length, 1, 'ONDC confirm must create exactly one Sale');
    assert.strictEqual(ondcSales[0].storeId, store.id);
    assert.strictEqual(ondcSales[0].items.length, 2, 'ONDC confirm must persist 2 SaleItem rows');

    const ondcCustomer = await prisma.customer.findUnique({ where: { phone: ondcPhone } });
    assert(ondcCustomer, 'ONDC customer must exist');
    assert.strictEqual(ondcCustomer.totalOrders, 1, 'Customer.totalOrders must be incremented exactly once');
    assert.strictEqual(Number(ondcCustomer.totalSales), Number(ondcSales[0].amount), 'Customer.totalSales must match sale amount');

    const attaAfterOndc = await prisma.product.findUnique({ where: { id: atta.id } });
    const oilAfterOndc = await prisma.product.findUnique({ where: { id: oil.id } });
    assert.strictEqual(Number(attaAfterOndc!.currentStock), 8, 'Atta stock must decrement from 10 to 8');
    assert.strictEqual(Number(oilAfterOndc!.currentStock), 7, 'Oil stock must decrement from 8 to 7');

    const ondcMovements = await prisma.stockMovement.findMany({
      where: { refType: 'SALE', refId: ondcSales[0].id },
    });
    assert.strictEqual(ondcMovements.length, 2, 'ONDC confirm must create 2 SALE_OUT StockMovement rows');

    assert.strictEqual(
      routedEvents.some((e) => e.type === EventType.SALE_ADD),
      false,
      'ONDC handleConfirm must NOT emit EventType.SALE_ADD',
    );
    assert.strictEqual(
      routedEvents.filter((e) => e.type === EventType.CUSTOMER_UPDATED).length,
      1,
      'ONDC handleConfirm must emit post-commit CUSTOMER_UPDATED exactly once',
    );
    console.log('   ✓ ONDC handleConfirm records 1 Sale, 1 Customer increment, SaleItems, StockMovements, and no SALE_ADD');

    // ─── Test B: Replaying BILL_PARSED, SALE_ADD, and INVENTORY_INTENT 3 times is idempotent ───
    const ciAgent = new CustomerIntelligenceAgent(prisma, spyEventRouter, ledger);
    const invAgent = new InventoryAgent(prisma, spyEventRouter);

    // B1. BILL_PARSED replay x3 (also tests Decimal precision: 0.10 + 0.20 = 0.30)
    const billPhone = `+919200${String(Date.now()).slice(-6)}`;
    const billEvent: BaseEvent = {
      id: `evt_bill_${runTag}`,
      type: EventType.BILL_PARSED,
      source: EventSource.WHATSAPP,
      payload: { amount: 0.1, mode: 'UPI', confidence: 0.95, phone: billPhone },
    };
    for (let i = 0; i < 3; i++) {
      await ciAgent.process({ data: billEvent } as any);
    }
    await ciAgent.process({
      data: {
        id: `evt_bill2_${runTag}`,
        type: EventType.BILL_PARSED,
        source: EventSource.WHATSAPP,
        payload: { amount: 0.2, mode: 'UPI', confidence: 0.95, phone: billPhone },
      },
    } as any);
    const billCustomer = await prisma.customer.findUnique({ where: { phone: billPhone } });
    assert.strictEqual(billCustomer!.totalOrders, 2, 'Replayed BILL_PARSED must not double-increment orders');
    assert.strictEqual(billCustomer!.totalSales.toFixed(2), '0.30', 'Decimal arithmetic must avoid 0.30000000000000004 drift');

    // B2. SALE_ADD with storeId + items replay x3
    const saleAddPhone = `+919300${String(Date.now()).slice(-6)}`;
    const saleAddEvent: BaseEvent = {
      id: `evt_sale_add_${runTag}`,
      type: EventType.SALE_ADD,
      source: EventSource.APP,
      payload: {
        amount: 235,
        mode: 'CASH',
        phone: saleAddPhone,
        storeId: store.id,
        items: [{ sku: 'sku_atta_5kg', quantity: 1, unitPrice: 235 }],
      },
    };
    for (let i = 0; i < 3; i++) {
      await ciAgent.process({ data: saleAddEvent } as any);
    }
    const saleAddSales = await prisma.sale.findMany({ where: { eventId: saleAddEvent.id }, include: { items: true } });
    assert.strictEqual(saleAddSales.length, 1, 'Replayed SALE_ADD must create exactly one Sale');
    assert.strictEqual(saleAddSales[0].storeId, store.id, 'SALE_ADD must persist storeId');
    assert.strictEqual(saleAddSales[0].items.length, 1, 'SALE_ADD must persist SaleItem');
    const attaAfterSaleAdd = await prisma.product.findUnique({ where: { id: atta.id } });
    assert.strictEqual(Number(attaAfterSaleAdd!.currentStock), 7, 'Replayed SALE_ADD must deduct stock only once (8 -> 7)');

    // B3. INVENTORY_INTENT replay x3
    const invEvent: BaseEvent = {
      id: `evt_inv_${runTag}`,
      type: EventType.INVENTORY_INTENT,
      source: EventSource.APP,
      payload: {
        storeId: store.id,
        intent: 'STOCK_IN',
        sku: 'sku_atta_5kg',
        quantity: 5,
        source: 'APP',
      },
    };
    for (let i = 0; i < 3; i++) {
      await invAgent.process({ data: invEvent } as any);
    }
    const attaAfterInv = await prisma.product.findUnique({ where: { id: atta.id } });
    assert.strictEqual(Number(attaAfterInv!.currentStock), 12, 'Replayed INVENTORY_INTENT must add stock only once (7 -> 12)');
    const invMovements = await prisma.stockMovement.findMany({ where: { eventId: invEvent.id } });
    assert.strictEqual(invMovements.length, 1, 'Replayed INVENTORY_INTENT must create exactly one StockMovement');
    console.log('   ✓ Replaying BILL_PARSED, SALE_ADD, and INVENTORY_INTENT 3x produces zero duplicates');

    // ─── Test C: Concurrent ADJUST_STOCK and SALE_OUT never lose updates or produce negative stock ───
    const raceProduct = await ledger.createProduct(store.id, {
      sku: 'sku_race_item',
      name: 'Race Condition Test Item',
      sellPrice: 100,
      openingStock: 5,
      lowStockAlert: 1,
    });

    // Launch 8 concurrent SALE_OUT of qty 1 on a product with stock 5 -> exactly 5 must succeed, 3 must throw InsufficientStockError
    const saleOutResults = await Promise.allSettled(
      Array.from({ length: 8 }, (_, idx) =>
        ledger.applyStockOp({
          storeId: store.id,
          productId: raceProduct.id,
          quantity: 1,
          type: 'SALE_OUT',
          eventId: `evt_race_out_${runTag}_${idx}`,
        }),
      ),
    );
    const succeeded = saleOutResults.filter((r) => r.status === 'fulfilled');
    const failed = saleOutResults.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    assert.strictEqual(succeeded.length, 5, `Expected exactly 5 SALE_OUT successes, got ${succeeded.length}`);
    assert.strictEqual(failed.length, 3, `Expected 3 InsufficientStockError rejections, got ${failed.length}`);
    for (const f of failed) {
      assert(f.reason instanceof InsufficientStockError, `Expected InsufficientStockError, got ${f.reason}`);
    }
    const raceAfterOut = await prisma.product.findUnique({ where: { id: raceProduct.id } });
    assert.strictEqual(Number(raceAfterOut!.currentStock), 0, 'Stock must be exactly 0, never negative');

    // Concurrent ADJUST_STOCK (to 10) + SALE_OUT (of 3) -> final balance must match sum of all movements (no lost updates!)
    await Promise.allSettled([
      ledger.adjustStock({
        storeId: store.id,
        productId: raceProduct.id,
        targetStock: 10,
        eventId: `evt_race_adj_${runTag}`,
      }),
      ledger.applyStockOp({
        storeId: store.id,
        productId: raceProduct.id,
        quantity: 3,
        type: 'SALE_OUT',
        eventId: `evt_race_out2_${runTag}`,
      }),
    ]);

    const raceFinal = await prisma.product.findUnique({ where: { id: raceProduct.id } });
    const allMovements = await prisma.stockMovement.findMany({ where: { productId: raceProduct.id } });
    const sumOfMovements = allMovements.reduce((acc, m) => acc.plus(m.quantity), new Prisma.Decimal(0));
    assert(Number(raceFinal!.currentStock) >= 0, 'Non-service product stock must never be negative');
    assert.strictEqual(
      raceFinal!.currentStock.toFixed(3),
      sumOfMovements.toFixed(3),
      'Product.currentStock must equal the exact sum of all StockMovement rows (zero lost updates)',
    );

    // Service product is allowed to record SALE_OUT without failing non-negative stock guard
    const svcRes = await ledger.applyStockOp({
      storeId: store.id,
      productId: serviceItem.id,
      quantity: 1,
      type: 'SALE_OUT',
      eventId: `evt_svc_${runTag}`,
    });
    assert.strictEqual(svcRes.balance, -1, 'Service products are exempt from non-negative stock guard');
    console.log('   ✓ Concurrent ADJUST_STOCK and SALE_OUT preserve ledger invariants with zero lost updates or negative stock');
  } finally {
    await prisma.$disconnect();
  }
}

async function main() {
  console.log('🚀 Starting Transactional Ledger & Prisma Decimal Verification Suite...\n');
  await runUnitChecks();
  await runPostgresIntegrationTests();
  console.log('\n🎉 ALL TRANSACTIONAL LEDGER TESTS PASSED!\n');
}

main().catch((err) => {
  console.error('❌ Ledger test suite failed:', err);
  process.exit(1);
});
