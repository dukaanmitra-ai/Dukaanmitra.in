import assert from 'assert';
import {
  calculateGstBreakdown,
  extractStateCodeFromGstin,
  getFinancialYear,
  isInterStateSale,
} from '../src/core/services/gst.service';
import { PosCheckoutService } from '../src/core/services/pos-checkout.service';
import { generateGstInvoicePdfBuffer } from '../src/core/services/invoice-pdf.service';
import { CustomerIntelligenceAgent } from '../src/core/agents/customer-intelligence.agent';
import { WhatsAppMunimService } from '../src/core/agents/whatsapp-munim.agent';
import { OndcService } from '../src/core/integration/ondc.service';
import { EventSource, EventType } from '../src/core/events/types';

/**
 * In-memory transactional Prisma mock with true snapshot/rollback and serialized
 * transaction lock semantics so atomicity, rollback, and concurrent invoice
 * numbering can be verified deterministically without an external Postgres server.
 */
function createTransactionalMockPrisma() {
  interface DbState {
    stores: Map<string, any>;
    products: Map<string, any>;
    customers: Map<string, any>;
    sales: any[];
    saleItems: any[];
    invoices: any[];
    stockMovements: any[];
    invoiceCounters: Map<string, { id: string; storeId: string; financialYear: string; lastSeq: number }>;
    seq: number;
  }

  let state: DbState = {
    stores: new Map([
      [
        'store_sharma_01',
        {
          id: 'store_sharma_01',
          name: 'Sharma Kirana & General Store',
          phone: '+919876543210',
          address: '14 MG Road, Pune, Maharashtra',
          gstin: '27AABCS1429B1Z5',
        },
      ],
    ]),
    products: new Map([
      [
        'prod_milk',
        {
          id: 'prod_milk',
          storeId: 'store_sharma_01',
          sku: 'AMUL-GOLD-500',
          name: 'Amul Gold 500ml',
          hsn: '0401',
          sellPrice: 34,
          taxRate: 0,
          currentStock: 18,
          lowStockAlert: 5,
          isService: false,
          isActive: true,
        },
      ],
      [
        'prod_oil',
        {
          id: 'prod_oil',
          storeId: 'store_sharma_01',
          sku: 'FORTUNE-OIL-1L',
          name: 'Fortune Mustard Oil 1L',
          hsn: '1514',
          sellPrice: 165,
          taxRate: 5,
          currentStock: 14,
          lowStockAlert: 5,
          isService: false,
          isActive: true,
        },
      ],
      [
        'prod_noodles',
        {
          id: 'prod_noodles',
          storeId: 'store_sharma_01',
          sku: 'MAGGI-280G',
          name: 'Nestle Maggi 4-Pack',
          hsn: '1902',
          sellPrice: 56,
          taxRate: 12,
          currentStock: 20,
          lowStockAlert: 5,
          isService: false,
          isActive: true,
        },
      ],
      [
        'prod_marie',
        {
          id: 'prod_marie',
          storeId: 'store_sharma_01',
          sku: 'BRIT-MARIE',
          name: 'Britannia Marie Gold',
          hsn: '1905',
          sellPrice: 35,
          taxRate: 18,
          currentStock: 24,
          lowStockAlert: 5,
          isService: false,
          isActive: true,
        },
      ],
    ]),
    customers: new Map(),
    sales: [],
    saleItems: [],
    invoices: [],
    stockMovements: [],
    invoiceCounters: new Map(),
    seq: 1,
  };

  function cloneState(s: DbState): DbState {
    return {
      stores: new Map(Array.from(s.stores.entries()).map(([k, v]) => [k, { ...v }])),
      products: new Map(Array.from(s.products.entries()).map(([k, v]) => [k, { ...v }])),
      customers: new Map(Array.from(s.customers.entries()).map(([k, v]) => [k, { ...v }])),
      sales: s.sales.map((x) => ({ ...x })),
      saleItems: s.saleItems.map((x) => ({ ...x })),
      invoices: s.invoices.map((x) => ({ ...x })),
      stockMovements: s.stockMovements.map((x) => ({ ...x })),
      invoiceCounters: new Map(Array.from(s.invoiceCounters.entries()).map(([k, v]) => [k, { ...v }])),
      seq: s.seq,
    };
  }

  function makeClient(db: DbState) {
    return {
      store: {
        findUnique: async ({ where }: any) => db.stores.get(where.id) ?? null,
      },
      product: {
        findFirst: async ({ where }: any) => {
          for (const p of db.products.values()) {
            if (where.id && p.id !== where.id) continue;
            if (where.storeId && p.storeId !== where.storeId) continue;
            if (where.sku && p.sku !== where.sku) continue;
            if (typeof where.isActive === 'boolean' && p.isActive !== where.isActive) continue;
            return { ...p };
          }
          return null;
        },
        findUnique: async ({ where }: any) => {
          if (where.id) return db.products.get(where.id) ?? null;
          if (where.storeId_sku) {
            for (const p of db.products.values()) {
              if (p.storeId === where.storeId_sku.storeId && p.sku === where.storeId_sku.sku) {
                return { ...p };
              }
            }
          }
          return null;
        },
        update: async ({ where, data }: any) => {
          const existing = db.products.get(where.id);
          if (!existing) throw new Error(`Product ${where.id} not found`);
          const updated = { ...existing };
          if (data.currentStock?.decrement !== undefined) {
            updated.currentStock -= data.currentStock.decrement;
          } else if (data.currentStock?.increment !== undefined) {
            updated.currentStock += data.currentStock.increment;
          } else if (typeof data.currentStock === 'number') {
            updated.currentStock = data.currentStock;
          }
          db.products.set(where.id, updated);
          return { ...updated };
        },
      },
      customer: {
        findUnique: async ({ where }: any) => {
          for (const c of db.customers.values()) {
            if (where.phone && c.phone === where.phone) return { ...c };
            if (where.id && c.id === where.id) return { ...c };
          }
          return null;
        },
        create: async ({ data }: any) => {
          const id = `cust_${db.seq++}`;
          const rec = { id, totalSales: 0, totalOrders: 0, averageOrderValue: 0, ...data };
          db.customers.set(id, rec);
          return { ...rec };
        },
        update: async ({ where, data }: any) => {
          const existing = db.customers.get(where.id);
          if (!existing) throw new Error(`Customer ${where.id} not found`);
          const updated = { ...existing, ...data };
          if (data.totalSales?.increment !== undefined) {
            updated.totalSales = existing.totalSales + data.totalSales.increment;
          }
          if (data.totalOrders?.increment !== undefined) {
            updated.totalOrders = existing.totalOrders + data.totalOrders.increment;
          }
          db.customers.set(where.id, updated);
          return { ...updated };
        },
      },
      invoiceCounter: {
        findUnique: async ({ where }: any) => {
          const key = `${where.storeId_financialYear.storeId}::${where.storeId_financialYear.financialYear}`;
          return db.invoiceCounters.get(key) ?? null;
        },
        upsert: async ({ where, update, create }: any) => {
          const key = `${where.storeId_financialYear.storeId}::${where.storeId_financialYear.financialYear}`;
          const existing = db.invoiceCounters.get(key);
          if (existing) {
            const nextSeq = existing.lastSeq + (update.lastSeq?.increment ?? 1);
            const updated = { ...existing, lastSeq: nextSeq };
            db.invoiceCounters.set(key, updated);
            return { ...updated };
          }
          const created = {
            id: `cnt_${db.seq++}`,
            storeId: create.storeId,
            financialYear: create.financialYear,
            lastSeq: create.lastSeq,
          };
          db.invoiceCounters.set(key, created);
          return { ...created };
        },
      },
      sale: {
        create: async ({ data }: any) => {
          const rec = { id: `sale_${db.seq++}`, createdAt: new Date(), ...data };
          db.sales.push(rec);
          return { ...rec };
        },
      },
      saleItem: {
        create: async ({ data }: any) => {
          const rec = { id: `sitem_${db.seq++}`, ...data };
          db.saleItems.push(rec);
          return { ...rec };
        },
      },
      stockMovement: {
        create: async ({ data }: any) => {
          const rec = { id: `mov_${db.seq++}`, createdAt: new Date(), ...data };
          db.stockMovements.push(rec);
          return { ...rec };
        },
      },
      invoice: {
        create: async ({ data }: any) => {
          const dup = db.invoices.find(
            (inv) => inv.storeId === data.storeId && inv.invoiceNumber === data.invoiceNumber
          );
          if (dup) throw new Error(`Duplicate invoiceNumber ${data.invoiceNumber}`);
          const rec = { id: `inv_${db.seq++}`, createdAt: new Date(), ...data };
          db.invoices.push(rec);
          return { ...rec };
        },
        findUnique: async ({ where }: any) => {
          const inv = db.invoices.find((x) => x.id === where.id);
          if (!inv) return null;
          return {
            ...inv,
            store: db.stores.get(inv.storeId),
            sale: {
              ...db.sales.find((s) => s.id === inv.saleId),
              items: db.saleItems
                .filter((si) => si.saleId === inv.saleId)
                .map((si) => ({ ...si, product: db.products.get(si.productId) })),
            },
          };
        },
      },
    };
  }

  // Serialized lock queue to emulate PostgreSQL row-level transaction serialization
  let txQueue: Promise<any> = Promise.resolve();

  const prismaMock: any = {
    get _state() {
      return state;
    },
    $transaction: async (fn: (tx: any) => Promise<any>) => {
      const run = async () => {
        const workingCopy = cloneState(state);
        const txClient = makeClient(workingCopy);
        const result = await fn(txClient);
        // Commit only if fn succeeds without throwing
        state = workingCopy;
        return result;
      };
      const next = txQueue.then(run, run);
      txQueue = next.catch(() => undefined);
      return next;
    },
  };

  // Delegate non-transactional calls directly to live state
  Object.defineProperties(prismaMock, {
    store: { get: () => makeClient(state).store },
    product: { get: () => makeClient(state).product },
    customer: { get: () => makeClient(state).customer },
    invoiceCounter: { get: () => makeClient(state).invoiceCounter },
    sale: { get: () => makeClient(state).sale },
    saleItem: { get: () => makeClient(state).saleItem },
    stockMovement: { get: () => makeClient(state).stockMovement },
    invoice: { get: () => makeClient(state).invoice },
  });

  return prismaMock;
}

async function runTests() {
  console.log('🧪 Starting Synchronous POS Checkout & GST Invoice Engine Test Suite...\n');

  // 1. Mixed tax slabs (0%, 5%, 12%, 18%) — Intra-state vs Inter-state
  console.log('1️⃣ Testing Indian GST calculator (0%, 5%, 12%, 18% slabs — CGST/SGST vs IGST)...');
  assert.strictEqual(getFinancialYear(new Date('2026-12-11T12:00:00Z')), 'FY26-27');
  assert.strictEqual(getFinancialYear(new Date('2027-02-15T12:00:00Z')), 'FY26-27');
  assert.strictEqual(getFinancialYear(new Date('2027-04-01T12:00:00Z')), 'FY27-28');
  assert.strictEqual(extractStateCodeFromGstin('27AABCS1429B1Z5'), '27');
  assert.strictEqual(isInterStateSale({ storeGstin: '27AABCS1429B1Z5', buyerGstin: '27XYZAB1234C1Z1' }), false);
  assert.strictEqual(isInterStateSale({ storeGstin: '27AABCS1429B1Z5', buyerGstin: '07XYZAB1234C1Z1' }), true);

  const mixedItems = [
    { name: 'Amul Gold 500ml', hsn: '0401', quantity: 2, unitPrice: 34, taxRate: 0 },
    { name: 'Fortune Mustard Oil 1L', hsn: '1514', quantity: 1, unitPrice: 165, taxRate: 5 },
    { name: 'Nestle Maggi 4-Pack', hsn: '1902', quantity: 1, unitPrice: 56, taxRate: 12 },
    { name: 'Britannia Marie Gold', hsn: '1905', quantity: 2, unitPrice: 35, taxRate: 18 },
  ];

  const intra = calculateGstBreakdown(mixedItems, {
    storeGstin: '27AABCS1429B1Z5',
    buyerGstin: '27BBBBB1111B1Z2',
    taxInclusive: true,
  });
  assert.strictEqual(intra.isInterState, false);
  assert.strictEqual(intra.igstAmount, 0);
  assert.strictEqual(intra.grandTotal, 359);
  assert.strictEqual(Number((intra.subtotal + intra.taxAmount).toFixed(2)), intra.grandTotal);
  assert.strictEqual(Number((intra.cgstAmount + intra.sgstAmount).toFixed(2)), intra.taxAmount);
  assert.strictEqual(intra.slabSummary.length, 4);
  console.log(`   ✓ Intra-state mixed slabs: Taxable ₹${intra.subtotal}, CGST ₹${intra.cgstAmount}, SGST ₹${intra.sgstAmount}, Total ₹${intra.grandTotal}`);

  const inter = calculateGstBreakdown(mixedItems, {
    storeGstin: '27AABCS1429B1Z5',
    buyerGstin: '07CCCCC2222C1Z3',
    taxInclusive: true,
  });
  assert.strictEqual(inter.isInterState, true);
  assert.strictEqual(inter.cgstAmount, 0);
  assert.strictEqual(inter.sgstAmount, 0);
  assert.strictEqual(inter.igstAmount, intra.taxAmount);
  assert.strictEqual(inter.grandTotal, 359);
  console.log(`   ✓ Inter-state mixed slabs: Taxable ₹${inter.subtotal}, IGST ₹${inter.igstAmount}, Total ₹${inter.grandTotal}`);

  // 2. Atomic POS Checkout (Walk-in Cash, no phone number)
  console.log('\n2️⃣ Testing atomic POS walk-in checkout (no phone, stock deduction, sequential invoice)...');
  const prisma = createTransactionalMockPrisma();
  const posService = new PosCheckoutService(prisma);

  const walkInResult = await posService.checkout('store_sharma_01', {
    paymentMode: 'CASH',
    items: [
      { productId: 'prod_milk', quantity: 2 },
      { productId: 'prod_oil', quantity: 1 },
      { productId: 'prod_marie', quantity: 2 },
    ],
  });

  assert.strictEqual(walkInResult.sale.customerId, null, 'Walk-in sale must have customerId = null');
  assert.strictEqual(walkInResult.invoice.customerId, null, 'Walk-in invoice must have customerId = null');
  assert.strictEqual(walkInResult.items.length, 3, 'Must create 3 SaleItem rows');
  assert.strictEqual(walkInResult.movements.length, 3, 'Must create 3 StockMovement rows');
  assert(walkInResult.movements.every((m: any) => m.type === 'SALE_OUT' && m.quantity < 0));
  assert.strictEqual(prisma._state.products.get('prod_milk').currentStock, 16);
  assert.strictEqual(prisma._state.products.get('prod_oil').currentStock, 13);
  assert.strictEqual(prisma._state.products.get('prod_marie').currentStock, 22);
  assert.strictEqual(walkInResult.invoice.invoiceNumber, `${getFinancialYear()}/0001`);
  console.log(`   ✓ Walk-in checkout succeeded: Invoice #${walkInResult.invoice.invoiceNumber}, Total ₹${walkInResult.invoice.grandTotal}`);

  // 3. Transaction rollback on failure (no partial sale, no stock drift, no orphaned invoice number)
  console.log('\n3️⃣ Testing full transaction rollback on invalid/insufficient stock...');
  let failedAsExpected = false;
  try {
    await posService.checkout('store_sharma_01', {
      paymentMode: 'UPI',
      items: [
        { productId: 'prod_milk', quantity: 1 },
        { productId: 'prod_oil', quantity: 999 }, // exceeds available stock 13
      ],
    });
  } catch (err: any) {
    failedAsExpected = err.message.includes('Insufficient stock');
  }
  assert.strictEqual(failedAsExpected, true, 'Checkout with insufficient stock must fail');
  assert.strictEqual(prisma._state.products.get('prod_milk').currentStock, 16, 'Stock must remain unchanged after rollback');
  assert.strictEqual(prisma._state.sales.length, 1, 'No partial Sale row should be committed');
  assert.strictEqual(prisma._state.invoices.length, 1, 'No orphaned Invoice row should be committed');
  console.log('   ✓ Failed checkout rolled back cleanly with zero stock drift or orphaned invoice numbers');

  // 4. Concurrent checkouts receive distinct, consecutive FY invoice numbers
  console.log('\n4️⃣ Testing concurrent checkouts for distinct, consecutive invoice numbers...');
  const [c1, c2] = await Promise.all([
    posService.checkout('store_sharma_01', {
      paymentMode: 'CASH',
      items: [{ productId: 'prod_milk', quantity: 1 }],
    }),
    posService.checkout('store_sharma_01', {
      paymentMode: 'UPI',
      customerPhone: '+919876543219',
      customerName: 'Anil Kapoor',
      items: [{ productId: 'prod_noodles', quantity: 2 }],
    }),
  ]);
  const fy = getFinancialYear();
  const invNums = [c1.invoice.invoiceNumber, c2.invoice.invoiceNumber].sort();
  assert.deepStrictEqual(invNums, [`${fy}/0002`, `${fy}/0003`]);
  assert.strictEqual(prisma._state.customers.size, 1, 'Customer LTV record should be created only for sale with phone');
  console.log(`   ✓ Concurrent checkouts issued consecutive invoices: ${invNums.join(', ')}`);

  // 5. CustomerIntelligenceAgent walk-in SALE_ADD handling
  console.log('\n5️⃣ Testing CustomerIntelligenceAgent walk-in SALE_ADD persistence...');
  const agent = new CustomerIntelligenceAgent(prisma, { route: async () => {} } as any);
  const salesBefore = prisma._state.sales.length;
  const customersBefore = prisma._state.customers.size;
  await agent.process({
    data: {
      id: 'evt_walkin_1',
      type: EventType.SALE_ADD,
      source: EventSource.POS,
      payload: { amount: 120, mode: 'CASH', storeId: 'store_sharma_01' },
    },
  } as any);
  assert.strictEqual(prisma._state.sales.length, salesBefore + 1, 'Walk-in SALE_ADD must persist Sale');
  assert.strictEqual(prisma._state.sales[prisma._state.sales.length - 1].customerId, null);
  assert.strictEqual(prisma._state.customers.size, customersBefore, 'Walk-in SALE_ADD must not create Customer');
  console.log('   ✓ Walk-in SALE_ADD persisted Sale with customerId=null without touching Customer table');

  // 6. A4 GST PDF generation & WhatsApp Munim Slip
  console.log('\n6️⃣ Testing A4 GST Invoice PDF generation & WhatsApp Munim GST slip...');
  const pdfBuffer = generateGstInvoicePdfBuffer({
    invoiceNumber: walkInResult.invoice.invoiceNumber,
    date: walkInResult.invoice.createdAt,
    storeName: 'Sharma Kirana & General Store',
    storeGstin: '27AABCS1429B1Z5',
    isInterState: false,
    paymentMode: 'CASH',
    items: walkInResult.gst.items,
    slabSummary: walkInResult.gst.slabSummary,
    subtotal: walkInResult.gst.subtotal,
    cgstAmount: walkInResult.gst.cgstAmount,
    sgstAmount: walkInResult.gst.sgstAmount,
    igstAmount: walkInResult.gst.igstAmount,
    taxAmount: walkInResult.gst.taxAmount,
    grandTotal: walkInResult.gst.grandTotal,
  });
  const pdfText = pdfBuffer.toString('utf8');
  assert(pdfText.startsWith('%PDF-1.4'), 'PDF must start with %PDF-1.4 header');
  assert(pdfText.trim().endsWith('%%EOF'), 'PDF must end with %%EOF trailer');
  assert(pdfText.includes('27AABCS1429B1Z5'), 'PDF must include store GSTIN');
  assert(pdfText.includes(walkInResult.invoice.invoiceNumber), 'PDF must include sequential invoice number');
  assert(pdfText.includes('1514') && pdfText.includes('1905'), 'PDF must include item HSN codes');
  assert(pdfText.includes('CGST:') && pdfText.includes('SGST:'), 'Intra-state PDF must include CGST and SGST');

  assert(walkInResult.whatsappSlip.includes('27AABCS1429B1Z5'), 'WhatsApp slip must include store GSTIN');
  assert(walkInResult.whatsappSlip.includes('HSN 1514'), 'WhatsApp slip must include item HSN codes');
  assert(walkInResult.whatsappSlip.includes('/api/invoices/'), 'WhatsApp slip must include PDF link');
  console.log(`   ✓ Generated valid ${pdfBuffer.length}-byte A4 GST PDF & updated WhatsApp Munim slip`);

  // 7. OndcService handleSelect & handleConfirm with shared GST & stock deduction
  console.log('\n7️⃣ Testing OndcService shared GST calculator & stock deduction...');
  prisma._state.products.set('prod_ondc_milk', {
    id: 'prod_ondc_milk',
    storeId: 'dm_kirana_central_01',
    sku: 'sku_milk_500ml',
    name: 'Amul Taaza Toned Milk 500ml',
    hsn: '0401',
    sellPrice: 27,
    taxRate: 0,
    currentStock: 15,
    lowStockAlert: 5,
    isService: false,
    isActive: true,
  });
  prisma._state.products.set('prod_ondc_maggi', {
    id: 'prod_ondc_maggi',
    storeId: 'dm_kirana_central_01',
    sku: 'sku_maggi_4pack',
    name: 'Nestle Maggi 2-Minute Masala Noodles 280g',
    hsn: '1902',
    sellPrice: 56,
    taxRate: 12,
    currentStock: 60,
    lowStockAlert: 5,
    isService: false,
    isActive: true,
  });

  const ondc = new OndcService(prisma);
  const baseCtx: any = {
    domain: 'nic2004:52110',
    country: 'IND',
    city: 'std:011',
    action: 'select',
    core_version: '1.2.0',
    bap_id: 'buyerapp.ondc.org',
    bap_uri: 'https://buyerapp.ondc.org',
    bpp_id: 'bpp.dukaanmitra.in',
    bpp_uri: 'https://api.dukaanmitra.in/ondc',
    transaction_id: 'txn_gst_1',
    message_id: 'msg_gst_1',
    timestamp: new Date().toISOString(),
  };

  // Intra-state (Delhi 110001) mixed 0% (milk) + 12% (maggi)
  const ondcIntra = ondc.handleSelect({
    context: baseCtx,
    message: {
      order: {
        provider: { id: 'dm_kirana_central_01' },
        items: [
          { id: 'sku_milk_500ml', quantity: { count: 2 } }, // 54 @ 0%
          { id: 'sku_maggi_4pack', quantity: { count: 1 } }, // 56 @ 12% -> tax 6.72 (CGST 3.36, SGST 3.36)
        ],
        fulfillments: [{ end: { location: { address: { area_code: '110001' } } } }],
      },
    },
  });
  const cgstEntry = ondcIntra.message.order.quote.breakup.find((b: any) => b.title === 'CGST');
  const sgstEntry = ondcIntra.message.order.quote.breakup.find((b: any) => b.title === 'SGST');
  assert.strictEqual(cgstEntry.price.value, '3.36');
  assert.strictEqual(sgstEntry.price.value, '3.36');

  // Inter-state (Mumbai 400001) -> IGST 6.72
  const ondcInter = ondc.handleSelect({
    context: baseCtx,
    message: {
      order: {
        provider: { id: 'dm_kirana_central_01' },
        items: [
          { id: 'sku_milk_500ml', quantity: { count: 2 } },
          { id: 'sku_maggi_4pack', quantity: { count: 1 } },
        ],
        fulfillments: [{ end: { location: { address: { area_code: '400001' } } } }],
      },
    },
  });
  const igstEntry = ondcInter.message.order.quote.breakup.find((b: any) => b.title === 'IGST');
  assert.strictEqual(igstEntry.price.value, '6.72');

  const saleItemsBefore = prisma._state.saleItems.length;
  const movementsBefore = prisma._state.stockMovements.length;
  await ondc.handleConfirm({
    context: { ...baseCtx, action: 'confirm' },
    message: {
      order: {
        provider: { id: 'dm_kirana_central_01' },
        items: [
          { id: 'sku_milk_500ml', quantity: { count: 2 } },
          { id: 'sku_maggi_4pack', quantity: { count: 1 } },
        ],
        billing: { name: 'ONDC Buyer', phone: '+919900112233', address: { city: 'New Delhi', area_code: '110001' } },
        fulfillments: [{ id: 'ful_1', type: 'Delivery', end: { location: { gps: '28.6,77.2' }, contact: { phone: '+919900112233' } } }],
        payment: { type: 'ON-ORDER', status: 'PAID' },
      },
    },
  });
  assert.strictEqual(prisma._state.saleItems.length, saleItemsBefore + 2, 'ONDC confirm must create SaleItem rows');
  assert.strictEqual(prisma._state.stockMovements.length, movementsBefore + 2, 'ONDC confirm must create StockMovement SALE_OUT rows');
  assert.strictEqual(prisma._state.products.get('prod_ondc_milk').currentStock, 13);
  assert.strictEqual(prisma._state.products.get('prod_ondc_maggi').currentStock, 59);
  console.log('   ✓ ONDC select & confirm verified with per-item GST slabs, SaleItems, and stock deduction');

  console.log('\n🎉 ALL POS CHECKOUT & GST INVOICE ENGINE TESTS PASSED!\n');
}

runTests().catch((err) => {
  console.error('❌ POS GST test suite failed:', err);
  process.exit(1);
});
