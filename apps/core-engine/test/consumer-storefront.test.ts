import assert from 'assert';
import {
  ConsumerStorefrontService,
  StorefrontHttpError,
  signConsumerToken,
} from '../src/core/services/consumer-storefront.service';

/**
 * In-memory Prisma mock exercising Store, Product, Customer, Sale, SaleItem,
 * and StockMovement models without requiring an external PostgreSQL server.
 */
function createMockPrisma() {
  const stores = new Map<string, any>([
    [
      'sharma-kirana-demo',
      {
        id: 'sharma-kirana-demo',
        name: 'Sharma Kirana & General Store',
        phone: '+919900001111',
        address: 'Sector 14, Gurugram',
        type: 'retail',
        currency: 'INR',
        settings: { upiId: 'sharmakirana@upi' },
      },
    ],
    [
      'other-store-99',
      {
        id: 'other-store-99',
        name: 'Verma Mart',
        phone: '+919900002222',
        address: 'DLF Phase 2, Gurugram',
        type: 'retail',
        currency: 'INR',
        settings: { upiId: 'vermamart@upi' },
      },
    ],
  ]);

  const products = new Map<string, any>([
    [
      'prod-atta',
      {
        id: 'prod-atta',
        storeId: 'sharma-kirana-demo',
        sku: 'ATTA-5KG',
        name: 'Aashirvaad Shudh Chakki Atta 5kg',
        category: 'Atta & Grains',
        unit: 'pack',
        packSize: 5,
        costPrice: 198, // MUST NEVER LEAK to consumer endpoints
        sellPrice: 245,
        taxRate: 0,
        openingStock: 25,
        currentStock: 10,
        lowStockAlert: 5,
        imageUrl: null,
        isService: false,
        isActive: true,
        source: 'TEMPLATE',
        metadata: { supplierMargin: 47, supplierName: 'Wholesale Co' },
      },
    ],
    [
      'prod-milk',
      {
        id: 'prod-milk',
        storeId: 'sharma-kirana-demo',
        sku: 'MILK-1L',
        name: 'Amul Taaza Toned Milk 1L',
        category: 'Dairy',
        unit: 'litre',
        packSize: 1,
        costPrice: 48,
        sellPrice: 56,
        taxRate: 0,
        openingStock: 30,
        currentStock: 2,
        lowStockAlert: 5,
        imageUrl: null,
        isService: false,
        isActive: true,
        source: 'MANUAL',
        metadata: { supplierMargin: 8 },
      },
    ],
    [
      'prod-inactive',
      {
        id: 'prod-inactive',
        storeId: 'sharma-kirana-demo',
        sku: 'OLD-SKU',
        name: 'Discontinued Soap',
        category: 'Household',
        unit: 'pcs',
        packSize: 1,
        costPrice: 10,
        sellPrice: 20,
        taxRate: 18,
        openingStock: 5,
        currentStock: 5,
        lowStockAlert: 1,
        imageUrl: null,
        isService: false,
        isActive: false,
        source: 'MANUAL',
        metadata: null,
      },
    ],
  ]);

  const customers = new Map<string, any>();
  const sales: any[] = [];
  const saleItems: any[] = [];
  const stockMovements: any[] = [];

  let seq = 1;

  const prisma: any = {
    store: {
      findUnique: async ({ where }: any) => stores.get(where.id) ?? null,
    },
    product: {
      findMany: async ({ where }: any) => {
        return Array.from(products.values()).filter((p) => {
          if (where.storeId && p.storeId !== where.storeId) return false;
          if (where.isActive !== undefined && p.isActive !== where.isActive) return false;
          if (where.id?.in && !where.id.in.includes(p.id)) return false;
          return true;
        });
      },
      update: async ({ where, data }: any) => {
        const p = products.get(where.id);
        if (!p) throw new Error('Product not found');
        if (data.currentStock?.decrement !== undefined) {
          p.currentStock -= data.currentStock.decrement;
        }
        return { ...p };
      },
    },
    customer: {
      findUnique: async ({ where }: any) => {
        if (where.phone) {
          return Array.from(customers.values()).find((c) => c.phone === where.phone) ?? null;
        }
        return customers.get(where.id) ?? null;
      },
      create: async ({ data }: any) => {
        const c = { id: `cust_${seq++}`, ...data, createdAt: new Date(), updatedAt: new Date() };
        customers.set(c.id, c);
        return c;
      },
      update: async ({ where, data }: any) => {
        const c = customers.get(where.id);
        Object.assign(c, data, { updatedAt: new Date() });
        return c;
      },
    },
    sale: {
      create: async ({ data }: any) => {
        const s = { id: `sale_${seq++}`, ...data, createdAt: new Date() };
        sales.push(s);
        return s;
      },
      findMany: async ({ where }: any) => {
        return sales
          .filter((s) => s.storeId === where.storeId && s.customerId === where.customerId)
          .map((s) => ({
            ...s,
            items: saleItems
              .filter((si) => si.saleId === s.id)
              .map((si) => ({
                ...si,
                product: products.get(si.productId),
              })),
          }));
      },
    },
    saleItem: {
      create: async ({ data }: any) => {
        const si = { id: `si_${seq++}`, ...data };
        saleItems.push(si);
        return si;
      },
    },
    stockMovement: {
      create: async ({ data }: any) => {
        const sm = { id: `sm_${seq++}`, ...data, createdAt: new Date() };
        stockMovements.push(sm);
        return sm;
      },
    },
  };

  return { prisma, products, sales, saleItems, stockMovements };
}

async function run() {
  console.log('🧪 Starting Consumer Storefront & Khata RBAC Test Suite...\n');
  const { prisma, products, sales, saleItems, stockMovements } = createMockPrisma();
  const service = new ConsumerStorefrontService(prisma);

  // 1. Public catalog must strip merchant costPrice, supplier margins, and inactive products
  const catalog = await service.getPublicCatalog('sharma-kirana-demo');
  assert.strictEqual(catalog.store.name, 'Sharma Kirana & General Store');
  assert.strictEqual(catalog.products.length, 2, 'Only active products should be returned');
  for (const prod of catalog.products) {
    assert.strictEqual((prod as any).costPrice, undefined, 'costPrice MUST NOT be exposed');
    assert.strictEqual((prod as any).metadata, undefined, 'metadata/supplier margins MUST NOT be exposed');
    assert.strictEqual((prod as any).openingStock, undefined, 'openingStock MUST NOT be exposed');
    assert.strictEqual((prod as any).lowStockAlert, undefined, 'lowStockAlert MUST NOT be exposed');
  }
  assert.strictEqual((catalog.store as any).phone, undefined, 'merchant phone MUST NOT be exposed');
  console.log('✓ Public catalog returns active products without leaking merchant cost prices or margins');

  // 2. Out-of-stock quantities must be rejected with 409 Conflict without mutating state
  let stockError: unknown = null;
  try {
    await service.createConsumerOrder('sharma-kirana-demo', {
      customerPhone: '9876543210',
      paymentMode: 'UPI',
      items: [{ productId: 'prod-milk', quantity: 5 }], // only 2 in stock
    });
  } catch (err) {
    stockError = err;
  }
  assert(stockError instanceof StorefrontHttpError, 'Should throw StorefrontHttpError');
  assert.strictEqual((stockError as StorefrontHttpError).statusCode, 409);
  assert.strictEqual(products.get('prod-milk').currentStock, 2, 'Stock must not decrement on failed order');
  assert.strictEqual(sales.length, 0, 'No Sale should be created on failed order');
  console.log('✓ Out-of-stock order blocked with 409 Conflict and zero side effects');

  // 3. Invalid payloads rejected with 400 Bad Request via Zod
  let validationError: unknown = null;
  try {
    await service.createConsumerOrder('sharma-kirana-demo', {
      customerPhone: '123',
      paymentMode: 'CASH', // invalid consumer paymentMode
      items: [],
    });
  } catch (err) {
    validationError = err;
  }
  assert(validationError instanceof StorefrontHttpError);
  assert.strictEqual((validationError as StorefrontHttpError).statusCode, 400);
  console.log('✓ Invalid checkout payload rejected with 400 Bad Request');

  // 4. Valid Khata order decrements Product.currentStock and writes Sale, SaleItem, StockMovement
  const order = await service.createConsumerOrder('sharma-kirana-demo', {
    customerPhone: '9876543210',
    customerName: 'Ramesh Sharma',
    paymentMode: 'KHATA',
    items: [
      { productId: 'prod-atta', quantity: 1 },
      { productId: 'prod-milk', quantity: 2 },
    ],
  });
  assert.strictEqual(order.amount, 245 + 56 * 2);
  assert.strictEqual(order.mode, 'KHATA');
  assert.strictEqual(products.get('prod-atta').currentStock, 9, 'Atta stock decremented by 1');
  assert.strictEqual(products.get('prod-milk').currentStock, 0, 'Milk stock decremented by 2');
  assert.strictEqual(sales.length, 1, 'Linked Sale created');
  assert.strictEqual(saleItems.length, 2, 'Linked SaleItems created');
  assert.strictEqual(stockMovements.length, 2, 'Linked StockMovements created');
  assert.strictEqual(stockMovements[0].refType, 'SALE');
  assert.strictEqual(stockMovements[0].refId, order.id);
  console.log('✓ Valid order decremented Product.currentStock and recorded Sale, SaleItem & StockMovement');

  // 5. Unauthenticated Khata request returns 401
  let unauthError: unknown = null;
  try {
    await service.getShopperKhata('sharma-kirana-demo', undefined);
  } catch (err) {
    unauthError = err;
  }
  assert(unauthError instanceof StorefrontHttpError);
  assert.strictEqual((unauthError as StorefrontHttpError).statusCode, 401);
  console.log('✓ Unauthenticated Khata request rejected with 401 Unauthorized');

  // 6. Cross-shop Khata request returns 403
  const otherStoreToken = signConsumerToken('other-store-99', '+919876543210');
  let crossShopError: unknown = null;
  try {
    await service.getShopperKhata('sharma-kirana-demo', `Bearer ${otherStoreToken}`);
  } catch (err) {
    crossShopError = err;
  }
  assert(crossShopError instanceof StorefrontHttpError);
  assert.strictEqual((crossShopError as StorefrontHttpError).statusCode, 403);
  console.log('✓ Cross-shop Khata request rejected with 403 Forbidden');

  // 7. Authenticated shopper Khata returns only their own ledger and settlement UPI URI
  const session = await service.createConsumerSession('sharma-kirana-demo', {
    phone: '9876543210',
    otp: '123456',
  });
  const khata = await service.getShopperKhata('sharma-kirana-demo', `Bearer ${session.token}`);
  assert.strictEqual(khata.pendingBalance, 357);
  assert.strictEqual(khata.entries.length, 1);
  assert(khata.settlementUpiUri?.startsWith('upi://pay?'), 'Settlement UPI URI generated');
  console.log('✓ Authenticated shopper Khata returns exact balance (₹357) and UPI settlement URI');

  // 8. Cross-customer phone override attempt returns 403
  let crossPhoneError: unknown = null;
  try {
    await service.getShopperKhata('sharma-kirana-demo', `Bearer ${session.token}`, '9876543211');
  } catch (err) {
    crossPhoneError = err;
  }
  assert(crossPhoneError instanceof StorefrontHttpError);
  assert.strictEqual((crossPhoneError as StorefrontHttpError).statusCode, 403);
  console.log('✓ Cross-customer phone query override rejected with 403 Forbidden');

  console.log('\n🎉 ALL CONSUMER STOREFRONT & KHATA RBAC TESTS PASSED!\n');
}

run().catch((err) => {
  console.error('❌ Consumer storefront test failed:', err);
  process.exit(1);
});
