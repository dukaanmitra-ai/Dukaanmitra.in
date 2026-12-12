/**
 * Idempotent Backfill Script — Legacy Stores -> Canonical core-engine PostgreSQL
 *
 * Imports legacy records from:
 *  - Firestore JSON export (--firestore <path>)
 *  - ai-services SQLite JSON export or sqlite3 DB (--sqlite <path>)
 *  - Dukaanmitra.in_App Drizzle PostgreSQL JSON export (--drizzle <path>)
 *
 * Guarantees idempotency via natural unique keys (Store.phone, Customer.phone,
 * Product.[storeId, sku]) and metadata.legacyId deduplication for append-only
 * ledger entries (Sale) and StockMovement rows. Re-running produces 0 duplicates.
 */

import fs from 'fs';
import { execFileSync } from 'child_process';
import { PrismaClient } from '@prisma/client';

export interface LegacyStoreRecord {
  legacyId: string;
  source: 'firestore' | 'sqlite' | 'drizzle';
  name: string;
  phone: string;
  ownerId?: string;
  type?: string;
  address?: string;
  gstin?: string;
  currency?: string;
  settings?: Record<string, unknown>;
}

export interface LegacyCustomerRecord {
  legacyId: string;
  storeLegacyId: string;
  source: 'firestore' | 'sqlite' | 'drizzle';
  phone: string;
  name?: string;
  balance?: number;
  totalSales?: number;
  totalOrders?: number;
  status?: string;
}

export interface LegacyProductRecord {
  legacyId: string;
  storeLegacyId: string;
  source: 'firestore' | 'sqlite' | 'drizzle';
  sku?: string;
  name: string;
  category?: string;
  unit?: string;
  costPrice?: number;
  sellPrice?: number;
  currentStock?: number;
  lowStockAlert?: number;
  barcode?: string;
}

export interface LegacyLedgerRecord {
  legacyId: string;
  storeLegacyId: string;
  customerPhone?: string;
  customerName?: string;
  source: 'firestore' | 'sqlite' | 'drizzle';
  type: 'SALE' | 'UDHAAR' | 'PAYMENT' | 'REFUND';
  amount: number;
  mode?: string;
  note?: string;
  createdAt?: string;
}

export interface LegacyStockMovementRecord {
  legacyId: string;
  storeLegacyId: string;
  productLegacyId?: string;
  productSku?: string;
  source: 'firestore' | 'sqlite' | 'drizzle';
  type: 'PURCHASE_IN' | 'SALE_OUT' | 'ADJUSTMENT' | 'RETURN' | 'OPENING';
  quantity: number;
  balance?: number;
  note?: string;
  actorId?: string;
  createdAt?: string;
}

export interface BackfillBundle {
  stores?: LegacyStoreRecord[];
  customers?: LegacyCustomerRecord[];
  products?: LegacyProductRecord[];
  ledger?: LegacyLedgerRecord[];
  stockMovements?: LegacyStockMovementRecord[];
}

export interface BackfillStats {
  storesCreated: number;
  storesSkipped: number;
  customersCreated: number;
  customersSkipped: number;
  productsCreated: number;
  productsSkipped: number;
  ledgerCreated: number;
  ledgerSkipped: number;
  movementsCreated: number;
  movementsSkipped: number;
}

function normalizeSku(name: string, legacyId: string, provided?: string): string {
  if (provided && provided.trim()) return provided.trim();
  const slug = name.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 16);
  return `${slug || 'SKU'}-${legacyId.slice(-6).toUpperCase()}`;
}

export async function runIdempotentBackfill(
  prisma: PrismaClient,
  bundle: BackfillBundle
): Promise<BackfillStats> {
  const stats: BackfillStats = {
    storesCreated: 0,
    storesSkipped: 0,
    customersCreated: 0,
    customersSkipped: 0,
    productsCreated: 0,
    productsSkipped: 0,
    ledgerCreated: 0,
    ledgerSkipped: 0,
    movementsCreated: 0,
    movementsSkipped: 0,
  };

  const storeIdMap = new Map<string, string>();
  const productIdMap = new Map<string, string>();

  // 1. Backfill Stores (idempotent by phone)
  for (const s of bundle.stores ?? []) {
    const existing = await prisma.store.findUnique({ where: { phone: s.phone } });
    if (existing) {
      storeIdMap.set(s.legacyId, existing.id);
      stats.storesSkipped++;
      continue;
    }
    const created = await prisma.store.create({
      data: {
        name: s.name,
        phone: s.phone,
        ownerId: s.ownerId,
        type: s.type || 'retail',
        address: s.address,
        gstin: s.gstin,
        currency: s.currency || 'INR',
        settings: { ...(s.settings || {}), legacyId: s.legacyId, legacySource: s.source } as any,
        isActive: true,
        onboardedAt: new Date(),
      },
    });
    storeIdMap.set(s.legacyId, created.id);
    stats.storesCreated++;
  }

  // 2. Backfill Customers (idempotent by phone)
  for (const c of bundle.customers ?? []) {
    const canonicalStoreId = storeIdMap.get(c.storeLegacyId);
    if (!canonicalStoreId) continue;

    const existing = await prisma.customer.findUnique({ where: { phone: c.phone } });
    if (existing) {
      stats.customersSkipped++;
      continue;
    }
    await prisma.customer.create({
      data: {
        storeId: canonicalStoreId,
        phone: c.phone,
        name: c.name || c.phone,
        balance: c.balance ?? 0,
        totalSales: c.totalSales ?? 0,
        totalOrders: c.totalOrders ?? 0,
        status: c.status || 'active',
        isActive: true,
        metadata: { legacyId: c.legacyId, legacySource: c.source } as any,
      },
    });
    stats.customersCreated++;
  }

  // 3. Backfill Products (idempotent by [storeId, sku])
  for (const p of bundle.products ?? []) {
    const canonicalStoreId = storeIdMap.get(p.storeLegacyId);
    if (!canonicalStoreId) continue;

    const sku = normalizeSku(p.name, p.legacyId, p.sku);
    const existing = await prisma.product.findUnique({
      where: { storeId_sku: { storeId: canonicalStoreId, sku } },
    });
    if (existing) {
      productIdMap.set(p.legacyId, existing.id);
      stats.productsSkipped++;
      continue;
    }
    const created = await prisma.product.create({
      data: {
        storeId: canonicalStoreId,
        sku,
        name: p.name,
        category: p.category,
        unit: p.unit || 'pcs',
        costPrice: p.costPrice ?? 0,
        sellPrice: p.sellPrice ?? 0,
        openingStock: p.currentStock ?? 0,
        currentStock: p.currentStock ?? 0,
        lowStockAlert: p.lowStockAlert ?? 5,
        barcode: p.barcode,
        source: 'IMPORT',
        isActive: true,
        metadata: { legacyId: p.legacyId, legacySource: p.source } as any,
      },
    });
    productIdMap.set(p.legacyId, created.id);
    stats.productsCreated++;
  }

  // 4. Backfill Append-Only Ledger Transactions (idempotent via eventId = `backfill:<source>:<legacyId>`)
  for (const entry of bundle.ledger ?? []) {
    const canonicalStoreId = storeIdMap.get(entry.storeLegacyId);
    if (!canonicalStoreId) continue;

    const idempotencyKey = `backfill:${entry.source}:${entry.legacyId}`;
    const existingSales = await prisma.sale.findMany({ where: { storeId: canonicalStoreId } });
    if (existingSales.some((s) => s.eventId === idempotencyKey)) {
      stats.ledgerSkipped++;
      continue;
    }

    const customer = entry.customerPhone
      ? await prisma.customer.findUnique({ where: { phone: entry.customerPhone } })
      : null;

    await prisma.sale.create({
      data: {
        storeId: canonicalStoreId,
        customerId: customer?.id,
        customerPhone: entry.customerPhone ?? customer?.phone,
        customerName: entry.customerName ?? customer?.name,
        type: entry.type,
        amount: entry.amount,
        mode: entry.mode || (entry.type === 'UDHAAR' ? 'UDHAAR' : 'CASH'),
        source: 'IMPORT',
        note: entry.note,
        eventId: idempotencyKey,
        metadata: { legacyId: entry.legacyId, legacySource: entry.source } as any,
        ...(entry.createdAt ? { createdAt: new Date(entry.createdAt) } : {}),
      },
    });
    stats.ledgerCreated++;
  }

  // 5. Backfill Stock Movements (idempotent via eventId = `backfill-sm:<source>:<legacyId>`)
  for (const mv of bundle.stockMovements ?? []) {
    const canonicalStoreId = storeIdMap.get(mv.storeLegacyId);
    if (!canonicalStoreId) continue;

    const idempotencyKey = `backfill-sm:${mv.source}:${mv.legacyId}`;
    const existingMovements = await prisma.stockMovement.findMany({ where: { storeId: canonicalStoreId } });
    if (existingMovements.some((m) => m.eventId === idempotencyKey)) {
      stats.movementsSkipped++;
      continue;
    }

    const productId = mv.productLegacyId ? productIdMap.get(mv.productLegacyId) : undefined;
    await prisma.stockMovement.create({
      data: {
        storeId: canonicalStoreId,
        productId,
        type: mv.type,
        quantity: mv.quantity,
        balance: mv.balance,
        actorId: mv.actorId,
        eventId: idempotencyKey,
        source: 'IMPORT',
        note: mv.note,
        ...(mv.createdAt ? { createdAt: new Date(mv.createdAt) } : {}),
      },
    });
    stats.movementsCreated++;
  }

  return stats;
}

function loadSqliteBundle(dbPath: string): BackfillBundle {
  const pyScript = `
import sqlite3, json, sys
conn = sqlite3.connect(sys.argv[1])
conn.row_factory = sqlite3.Row
def rows(q):
  try: return [dict(r) for r in conn.execute(q).fetchall()]
  except Exception: return []
print(json.dumps({
  "stores": [{"legacyId": r["id"], "source": "sqlite", "name": r["name"], "phone": "+91000" + r["id"].replace("-","")[:7], "type": r.get("kind","retail"), "currency": r.get("currency","INR")} for r in rows("SELECT * FROM businesses")],
  "products": [{"legacyId": r["id"], "storeLegacyId": r["business_id"], "source": "sqlite", "sku": r.get("sku"), "name": r["name"], "category": r.get("category"), "unit": r.get("unit","pcs"), "costPrice": r.get("cost_price") or 0, "sellPrice": r.get("selling_price") or 0, "currentStock": r.get("quantity") or 0, "lowStockAlert": r.get("reorder_level") or 5} for r in rows("SELECT * FROM products")],
  "stockMovements": [{"legacyId": r["id"], "storeLegacyId": r["business_id"], "productLegacyId": r["product_id"], "source": "sqlite", "type": "PURCHASE_IN" if (r.get("delta") or 0) > 0 else "ADJUSTMENT", "quantity": r.get("delta") or 0, "note": r.get("reason"), "actorId": r.get("actor_id"), "createdAt": r.get("created_at")} for r in rows("SELECT * FROM stock_movements")]
}))
`;
  const raw = execFileSync('python3', ['-c', pyScript, dbPath], { encoding: 'utf8' });
  return JSON.parse(raw) as BackfillBundle;
}

async function main() {
  const args = process.argv.slice(2);
  const getArg = (flag: string): string | undefined => {
    const idx = args.indexOf(flag);
    return idx >= 0 ? args[idx + 1] : undefined;
  };

  const firestoreFile = getArg('--firestore');
  const sqliteFile = getArg('--sqlite');
  const drizzleFile = getArg('--drizzle');

  if (!firestoreFile && !sqliteFile && !drizzleFile) {
    console.log('Usage: tsx scripts/backfill-canonical-db.ts [--firestore export.json] [--sqlite dukaanmitra.db] [--drizzle export.json]');
    process.exit(0);
  }

  const prisma = new PrismaClient();
  try {
    const combined: BackfillBundle = {
      stores: [],
      customers: [],
      products: [],
      ledger: [],
      stockMovements: [],
    };

    const mergeBundle = (b: BackfillBundle) => {
      combined.stores!.push(...(b.stores ?? []));
      combined.customers!.push(...(b.customers ?? []));
      combined.products!.push(...(b.products ?? []));
      combined.ledger!.push(...(b.ledger ?? []));
      combined.stockMovements!.push(...(b.stockMovements ?? []));
    };

    if (firestoreFile) {
      mergeBundle(JSON.parse(fs.readFileSync(firestoreFile, 'utf8')));
    }
    if (drizzleFile) {
      mergeBundle(JSON.parse(fs.readFileSync(drizzleFile, 'utf8')));
    }
    if (sqliteFile) {
      mergeBundle(loadSqliteBundle(sqliteFile));
    }

    const stats = await runIdempotentBackfill(prisma, combined);
    console.log('✅ Canonical backfill completed:', JSON.stringify(stats, null, 2));
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('❌ Backfill failed:', err);
    process.exit(1);
  });
}
