import assert from "assert";
import { performance } from "perf_hooks";
import { PrismaClient } from "@prisma/client";
import { InventoryService } from "../src/core/services/inventory.service";
import { InventoryAgent } from "../src/core/agents/inventory.agent";
import { EventRouter } from "../src/core/events/event-router";
import { BaseEvent, EventSource, EventType } from "../src/core/events/types";

interface MockProductRow {
  id: string;
  storeId: string;
  sku: string;
  name: string;
  hsn: string | null;
  category: string | null;
  unit: string;
  packSize: number;
  costPrice: number;
  sellPrice: number;
  taxRate: number;
  openingStock: number;
  currentStock: number;
  lowStockAlert: number;
  barcode: string | null;
  imageUrl: string | null;
  isService: boolean;
  source: string;
  confidence: number | null;
  metadata: unknown;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const TOTAL_PRODUCT_COLUMNS = 24;

function applySelect<T extends Record<string, unknown>>(
  row: T,
  select?: Record<string, boolean>
): Record<string, unknown> {
  if (!select) return { ...row };
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(select)) {
    if (v) out[k] = row[k];
  }
  return out;
}

class MockPrismaHarness {
  products: MockProductRow[] = [];
  stockMovements: Array<Record<string, unknown>> = [];
  annotations: Array<Record<string, unknown>> = [];
  counts: Record<string, number> = {};
  productFindManyColumnCounts: number[] = [];
  private seq = 1;

  private nextId(prefix: string): string {
    return `${prefix}_${this.seq++}`;
  }

  private record(op: string): void {
    this.counts[op] = (this.counts[op] ?? 0) + 1;
  }

  resetCounts(): void {
    this.counts = {};
    this.productFindManyColumnCounts = [];
  }

  totalQueries(): number {
    return Object.values(this.counts).reduce((a, b) => a + b, 0);
  }

  seedProducts(storeId: string, count: number): void {
    for (let i = 1; i <= count; i++) {
      const padded = String(i).padStart(3, "0");
      this.products.push({
        id: this.nextId("prod"),
        storeId,
        sku: `SKU-${padded}`,
        name: `Kirana Item ${padded}`,
        hsn: null,
        category: "Staples",
        unit: "pcs",
        packSize: 1,
        costPrice: 10 + i,
        sellPrice: 15 + i,
        taxRate: 5,
        openingStock: 20,
        currentStock: 20,
        lowStockAlert: 5,
        barcode: null,
        imageUrl: null,
        isService: false,
        source: "TEMPLATE",
        confidence: null,
        metadata: null,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    }
  }

  asPrisma(): PrismaClient {
    const buildProductRow = (data: Record<string, unknown>): MockProductRow => ({
      id: this.nextId("prod"),
      storeId: data.storeId as string,
      sku: data.sku as string,
      name: data.name as string,
      hsn: (data.hsn as string | null) ?? null,
      category: (data.category as string | null) ?? null,
      unit: (data.unit as string) ?? "pcs",
      packSize: (data.packSize as number) ?? 1,
      costPrice: (data.costPrice as number) ?? 0,
      sellPrice: (data.sellPrice as number) ?? 0,
      taxRate: (data.taxRate as number) ?? 0,
      openingStock: (data.openingStock as number) ?? 0,
      currentStock: (data.currentStock as number) ?? 0,
      lowStockAlert: (data.lowStockAlert as number) ?? 5,
      barcode: (data.barcode as string | null) ?? null,
      imageUrl: (data.imageUrl as string | null) ?? null,
      isService: (data.isService as boolean) ?? false,
      source: (data.source as string) ?? "TEMPLATE",
      confidence: (data.confidence as number | null) ?? null,
      metadata: data.metadata ?? null,
      isActive: (data.isActive as boolean) ?? true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const client = {
      product: {
        findUnique: async (args: {
          where?: { id?: string; storeId_sku?: { storeId: string; sku: string } };
          select?: Record<string, boolean>;
        }) => {
          this.record("product.findUnique");
          let found: MockProductRow | undefined;
          if (args.where?.id) {
            found = this.products.find((p) => p.id === args.where?.id);
          } else if (args.where?.storeId_sku) {
            const { storeId, sku } = args.where.storeId_sku;
            found = this.products.find((p) => p.storeId === storeId && p.sku === sku);
          }
          return found
            ? applySelect(found as unknown as Record<string, unknown>, args.select)
            : null;
        },

        findFirst: async (args: {
          where?: { id?: string; storeId?: string; sku?: string; isActive?: boolean };
          select?: Record<string, boolean>;
        }) => {
          this.record("product.findFirst");
          const found = this.products.find((p) => {
            if (args.where?.id !== undefined && p.id !== args.where.id) return false;
            if (args.where?.storeId !== undefined && p.storeId !== args.where.storeId) return false;
            if (args.where?.sku !== undefined && p.sku !== args.where.sku) return false;
            if (args.where?.isActive !== undefined && p.isActive !== args.where.isActive)
              return false;
            return true;
          });
          return found
            ? applySelect(found as unknown as Record<string, unknown>, args.select)
            : null;
        },

        findMany: async (
          args: {
            where?: { storeId?: string; isActive?: boolean; sku?: { in?: string[] } };
            select?: Record<string, boolean>;
          } = {}
        ) => {
          this.record("product.findMany");
          const colCount = args.select
            ? Object.values(args.select).filter(Boolean).length
            : TOTAL_PRODUCT_COLUMNS;
          this.productFindManyColumnCounts.push(colCount);

          const filtered = this.products.filter((p) => {
            if (args.where?.storeId !== undefined && p.storeId !== args.where.storeId) return false;
            if (args.where?.isActive !== undefined && p.isActive !== args.where.isActive)
              return false;
            if (args.where?.sku?.in !== undefined && !args.where.sku.in.includes(p.sku))
              return false;
            return true;
          });
          return filtered.map((p) =>
            applySelect(p as unknown as Record<string, unknown>, args.select)
          );
        },

        create: async (args: {
          data: Record<string, unknown>;
          select?: Record<string, boolean>;
        }) => {
          this.record("product.create");
          const row = buildProductRow(args.data);
          this.products.push(row);
          return applySelect(row as unknown as Record<string, unknown>, args.select);
        },

        createManyAndReturn: async (args: {
          data: Array<Record<string, unknown>>;
          skipDuplicates?: boolean;
          select?: Record<string, boolean>;
        }) => {
          this.record("product.createManyAndReturn");
          const created: Array<Record<string, unknown>> = [];
          for (const item of args.data) {
            const exists = this.products.some(
              (p) => p.storeId === item.storeId && p.sku === item.sku
            );
            if (exists) {
              if (args.skipDuplicates) continue;
              throw new Error(`Unique constraint failed on (storeId, sku): ${String(item.sku)}`);
            }
            const row = buildProductRow(item);
            this.products.push(row);
            created.push(applySelect(row as unknown as Record<string, unknown>, args.select));
          }
          return created;
        },

        update: async (args: {
          where: { id: string };
          data: Record<string, unknown>;
          select?: Record<string, boolean>;
        }) => {
          this.record("product.update");
          const row = this.products.find((p) => p.id === args.where.id);
          if (!row) throw new Error(`Product not found: ${args.where.id}`);
          const rowRec = row as unknown as Record<string, unknown>;
          for (const [k, v] of Object.entries(args.data)) {
            if (v && typeof v === "object" && "increment" in (v as Record<string, unknown>)) {
              rowRec[k] = Number(rowRec[k] ?? 0) + Number((v as { increment: number }).increment);
            } else if (v !== undefined) {
              rowRec[k] = v;
            }
          }
          row.updatedAt = new Date();
          return applySelect(rowRec, args.select);
        },

        upsert: async (args: {
          where: { storeId_sku: { storeId: string; sku: string } };
          update: Record<string, unknown>;
          create: Record<string, unknown>;
          select?: Record<string, boolean>;
        }) => {
          this.record("product.upsert");
          const { storeId, sku } = args.where.storeId_sku;
          const existing = this.products.find((p) => p.storeId === storeId && p.sku === sku);
          if (existing) {
            const existingRec = existing as unknown as Record<string, unknown>;
            for (const [k, v] of Object.entries(args.update)) {
              if (v !== undefined) existingRec[k] = v;
            }
            existing.updatedAt = new Date();
            return applySelect(existingRec, args.select);
          }
          const row = buildProductRow(args.create);
          this.products.push(row);
          return applySelect(row as unknown as Record<string, unknown>, args.select);
        },
      },

      stockMovement: {
        create: async (args: { data: Record<string, unknown> }) => {
          this.record("stockMovement.create");
          const row = { id: this.nextId("sm"), ...args.data, createdAt: new Date() };
          this.stockMovements.push(row);
          return { ...row };
        },

        createMany: async (args: { data: Array<Record<string, unknown>> }) => {
          this.record("stockMovement.createMany");
          for (const item of args.data) {
            this.stockMovements.push({ id: this.nextId("sm"), ...item, createdAt: new Date() });
          }
          return { count: args.data.length };
        },
      },

      annotation: {
        create: async (args: { data: Record<string, unknown> }) => {
          this.record("annotation.create");
          const row = { id: this.nextId("ann"), ...args.data, createdAt: new Date() };
          this.annotations.push(row);
          return { ...row };
        },

        createMany: async (args: { data: Array<Record<string, unknown>> }) => {
          this.record("annotation.createMany");
          for (const item of args.data) {
            this.annotations.push({ id: this.nextId("ann"), ...item, createdAt: new Date() });
          }
          return { count: args.data.length };
        },
      },

      store: {
        findFirst: async () => {
          this.record("store.findFirst");
          return null;
        },
      },
    };

    return client as unknown as PrismaClient;
  }
}

class MockEventRouter {
  emitted: Array<Record<string, unknown>> = [];
  async route(event: Record<string, unknown>): Promise<void> {
    this.emitted.push(event);
  }
  asEventRouter(): EventRouter {
    return this as unknown as EventRouter;
  }
}

async function runWorkloads() {
  const isBaselineMode = process.env.RECORD_BASELINE === "1";
  console.log(
    `\n🧪 Running Inventory Waterfall Benchmark & Regression Suite (${isBaselineMode ? "BASELINE" : "VERIFY"})...\n`
  );

  // ─── Workload 1: seedFromTemplate ('kirana', 12 SKUs) ─────────────────────
  {
    const db = new MockPrismaHarness();
    const service = new InventoryService(db.asPrisma());

    const t0 = performance.now();
    const coldRes = await service.seedFromTemplate("store-seed", "kirana");
    const coldMs = performance.now() - t0;
    const coldQueries = db.totalQueries();
    const coldCounts = { ...db.counts };

    assert.deepStrictEqual(
      coldRes,
      { created: 12, skipped: 0 },
      "Cold kirana seed should create 12 and skip 0"
    );
    assert.strictEqual(db.products.length, 12, "12 products should exist after cold seed");
    assert.strictEqual(
      db.stockMovements.length,
      12,
      "12 opening stock movements should exist for kirana"
    );

    // Simulate merchant edit to an existing seeded SKU
    const atta = db.products.find((p) => p.sku === "atta-1kg")!;
    atta.sellPrice = 52;

    db.resetCounts();
    const t1 = performance.now();
    const warmRes = await service.seedFromTemplate("store-seed", "kirana");
    const warmMs = performance.now() - t1;
    const warmQueries = db.totalQueries();
    const warmCounts = { ...db.counts };

    assert.deepStrictEqual(
      warmRes,
      { created: 0, skipped: 12 },
      "Warm kirana re-seed should create 0 and skip 12"
    );
    assert.strictEqual(
      db.products.find((p) => p.sku === "atta-1kg")!.sellPrice,
      52,
      "Merchant edit must be preserved"
    );

    console.log(`1️⃣ seedFromTemplate (kirana, 12 SKUs):`);
    console.log(`   Cold: ${coldQueries} queries (${coldMs.toFixed(2)}ms) ->`, coldCounts);
    console.log(`   Warm: ${warmQueries} queries (${warmMs.toFixed(2)}ms) ->`, warmCounts);

    if (!isBaselineMode) {
      assert(coldQueries <= 3, `Expected cold seedFromTemplate <= 3 queries, got ${coldQueries}`);
      assert.strictEqual(
        warmQueries,
        1,
        `Expected warm seedFromTemplate === 1 query, got ${warmQueries}`
      );
      assert.strictEqual(coldCounts["product.findMany"], 1);
      assert.strictEqual(coldCounts["product.createManyAndReturn"], 1);
      assert.strictEqual(coldCounts["stockMovement.createMany"], 1);
    }
  }

  // ─── Workload 2: handleOcr (20 line items vs 200 active products) ──────────
  {
    const db = new MockPrismaHarness();
    db.seedProducts("store-ocr", 200);
    const router = new MockEventRouter();
    const agent = new InventoryAgent(db.asPrisma(), router.asEventRouter());

    // 20 line items:
    // - 8 exact SKU matches (including duplicate SKU-001)
    // - 5 normalized SKU matches (e.g. "sku010")
    // - 5 case-insensitive name substring matches (e.g. "item 020")
    // - 2 unknown items (same unknown item twice to verify catalog.add handles duplicates)
    const lineItems = [
      { name: "SKU-001", quantity: 5, confidence: 0.95 },
      { name: "SKU-002", quantity: 3, confidence: 0.95 },
      { name: "SKU-003", quantity: 4, confidence: 0.95 },
      { name: "SKU-004", quantity: 2, confidence: 0.95 },
      { name: "SKU-005", quantity: 6, confidence: 0.95 },
      { name: "SKU-006", quantity: 1, confidence: 0.95 },
      { name: "SKU-007", quantity: 7, confidence: 0.95 },
      { name: "SKU-001", quantity: 4, confidence: 0.95 }, // duplicate SKU-001: 20 + 5 + 4 = 29
      { name: "sku010", quantity: 2, confidence: 0.9 },
      { name: "sku011", quantity: 3, confidence: 0.9 },
      { name: "sku012", quantity: 4, confidence: 0.9 },
      { name: "sku013", quantity: 5, confidence: 0.9 },
      { name: "sku014", quantity: 6, confidence: 0.9 },
      { name: "item 020", quantity: 2, confidence: 0.85 },
      { name: "item 021", quantity: 3, confidence: 0.85 },
      { name: "item 022", quantity: 4, confidence: 0.85 },
      { name: "item 023", quantity: 5, confidence: 0.85 },
      { name: "item 024", quantity: 6, confidence: 0.85 },
      { name: "Fresh Masala Chips", quantity: 10, unitPrice: 20, confidence: 0.8 },
      { name: "Fresh Masala Chips", quantity: 5, unitPrice: 20, confidence: 0.8 },
    ];

    const event: BaseEvent = {
      id: "evt-ocr-1",
      type: EventType.OCR_COMPLETED,
      source: EventSource.WHATSAPP,
      payload: {
        storeId: "store-ocr",
        assetId: "asset-ocr-1",
        docType: "purchase_invoice",
        confidence: 0.9,
        lineItems,
      },
    };

    const t0 = performance.now();
    await agent.process({ data: event } as never);
    const ms = performance.now() - t0;

    // Verify functional accuracy (especially duplicates & new product duplicate)
    const sku001 = db.products.find((p) => p.sku === "SKU-001")!;
    assert.strictEqual(sku001.currentStock, 29, "Duplicate SKU-001 should end at 20 + 5 + 4 = 29");
    const sku001Movements = db.stockMovements.filter((m) => m.productId === sku001.id);
    assert.deepStrictEqual(
      sku001Movements.map((m) => m.balance),
      [25, 29],
      "Duplicate SKU-001 StockMovement balances must be [25, 29]"
    );

    const newChip = db.products.find((p) => p.sku === "fresh-masala-chips")!;
    assert(newChip, "Unknown OCR item should be created");
    assert.strictEqual(
      newChip.currentStock,
      15,
      "Duplicate unknown OCR item should accumulate 10 + 5 = 15"
    );

    assert.strictEqual(
      router.emitted.length,
      19,
      "19 STOCK_MOVED events (18 existing + 1 duplicate of new item)"
    );
    const lastSku001Evt = router.emitted.filter((e) => e.payload.sku === "SKU-001").pop();
    assert.strictEqual(lastSku001Evt.payload.name, "Kirana Item 001");
    assert.strictEqual(lastSku001Evt.payload.balance, 29);

    console.log(`2️⃣ handleOcr (20 line items vs 200 active products):`);
    console.log(`   Total: ${db.totalQueries()} queries (${ms.toFixed(2)}ms) ->`, db.counts);
    console.log(`   product.findMany columns transferred:`, db.productFindManyColumnCounts);

    if (!isBaselineMode) {
      assert.strictEqual(
        db.counts["product.findMany"],
        1,
        "handleOcr must execute exactly 1 catalog findMany"
      );
      assert.deepStrictEqual(
        db.productFindManyColumnCounts,
        [6],
        "handleOcr catalog findMany must select exactly 6 columns"
      );
      assert.strictEqual(
        db.counts["product.findUnique"] ?? 0,
        0,
        "handleOcr must execute 0 product.findUnique calls"
      );
      assert.strictEqual(
        db.counts["product.findFirst"] ?? 0,
        0,
        "handleOcr must execute 0 product.findFirst calls"
      );
    }
  }

  // ─── Workload 3: handleDetection (20 detections vs 200 active products) ───
  {
    const db = new MockPrismaHarness();
    db.seedProducts("store-det", 200);
    const router = new MockEventRouter();
    const agent = new InventoryAgent(db.asPrisma(), router.asEventRouter());

    // 20 detections: 18 matched (including duplicate SKU-001 with count 15 then 12), 2 unmatched
    const detections = Array.from({ length: 20 }, (_, idx) => {
      if (idx === 0) {
        return {
          label: "item-1",
          box: { x: 0, y: 0, w: 0.1, h: 0.1 },
          confidence: 0.9,
          matchedSku: "SKU-001",
          count: 15,
        };
      }
      if (idx === 1) {
        return {
          label: "item-1-dup",
          box: { x: 0.1, y: 0, w: 0.1, h: 0.1 },
          confidence: 0.92,
          matchedSku: "sku001",
          count: 12,
        };
      }
      if (idx >= 18) {
        return { label: "shelf-edge", box: { x: 0.5, y: 0.5, w: 0.2, h: 0.2 }, confidence: 0.7 };
      }
      const padded = String(idx + 1).padStart(3, "0");
      return {
        label: `item-${padded}`,
        box: { x: 0.05 * idx, y: 0.1, w: 0.1, h: 0.1 },
        confidence: 0.88,
        matchedSku: idx % 2 === 0 ? `SKU-${padded}` : `sku${padded}`,
        count: 10 + idx, // differs from initial 20 except idx=10 (count=20 -> delta=0)
      };
    });

    const event: BaseEvent = {
      id: "evt-det-1",
      type: EventType.DETECTION_COMPLETED,
      source: EventSource.APP,
      payload: {
        storeId: "store-det",
        assetId: "asset-det-1",
        scene: "aisle-1",
        detections,
      },
    };

    const t0 = performance.now();
    await agent.process({ data: event } as never);
    const ms = performance.now() - t0;

    assert.strictEqual(db.annotations.length, 20, "All 20 annotations must be persisted");
    const sku001 = db.products.find((p) => p.sku === "SKU-001")!;
    assert.strictEqual(
      sku001.currentStock,
      12,
      "Duplicate shelf detection SKU-001 should end at 12 (20 -> 15 -> 12)"
    );
    const sku001Movements = db.stockMovements.filter((m) => m.productId === sku001.id);
    assert.deepStrictEqual(
      sku001Movements.map((m) => ({ qty: m.quantity, bal: m.balance })),
      [
        { qty: -5, bal: 15 },
        { qty: -3, bal: 12 },
      ],
      "Duplicate shelf detection deltas/balances must match sequential behavior"
    );

    console.log(`3️⃣ handleDetection (20 detections vs 200 active products):`);
    console.log(`   Total: ${db.totalQueries()} queries (${ms.toFixed(2)}ms) ->`, db.counts);
    console.log(`   product.findMany columns transferred:`, db.productFindManyColumnCounts);

    if (!isBaselineMode) {
      assert.strictEqual(
        db.counts["annotation.createMany"],
        1,
        "handleDetection must execute exactly 1 annotation.createMany"
      );
      assert.strictEqual(
        db.counts["annotation.create"] ?? 0,
        0,
        "handleDetection must execute 0 sequential annotation.create calls"
      );
      assert.strictEqual(
        db.counts["product.findMany"],
        1,
        "handleDetection must execute exactly 1 catalog findMany"
      );
      assert.deepStrictEqual(
        db.productFindManyColumnCounts,
        [6],
        "handleDetection catalog findMany must select exactly 6 columns"
      );
      assert.strictEqual(
        db.counts["product.findUnique"] ?? 0,
        0,
        "handleDetection must execute 0 product.findUnique calls"
      );
      assert.strictEqual(
        db.counts["product.findFirst"] ?? 0,
        0,
        "handleDetection must execute 0 product.findFirst calls"
      );
    }
  }

  // ─── Workload 4: ADJUST_STOCK (1 item via handleIntent) ──────────────────
  {
    const db = new MockPrismaHarness();
    db.seedProducts("store-adj", 20);
    const router = new MockEventRouter();
    const agent = new InventoryAgent(db.asPrisma(), router.asEventRouter());

    const event: BaseEvent = {
      id: "evt-adj-1",
      type: EventType.INVENTORY_INTENT,
      source: EventSource.APP,
      payload: {
        storeId: "store-adj",
        intent: "ADJUST_STOCK",
        sku: "SKU-005",
        quantity: 35,
        source: "APP",
        confidence: 1,
      },
    };

    const t0 = performance.now();
    await agent.process({ data: event } as never);
    const ms = performance.now() - t0;

    const sku005 = db.products.find((p) => p.sku === "SKU-005")!;
    assert.strictEqual(sku005.currentStock, 35, "ADJUST_STOCK should set currentStock to 35");
    assert.strictEqual(db.stockMovements.length, 1);
    assert.strictEqual(db.stockMovements[0].quantity, 15);
    assert.strictEqual(db.stockMovements[0].balance, 35);
    assert.strictEqual(router.emitted.length, 1);
    assert.strictEqual(router.emitted[0].payload.sku, "SKU-005");
    assert.strictEqual(router.emitted[0].payload.name, "Kirana Item 005");
    assert.strictEqual(router.emitted[0].payload.balance, 35);

    console.log(`4️⃣ ADJUST_STOCK (1 item via handleIntent):`);
    console.log(`   Total: ${db.totalQueries()} queries (${ms.toFixed(2)}ms) ->`, db.counts);

    if (!isBaselineMode) {
      // 1 resolveProduct (product.findUnique for exact sku), 1 product.update, 1 stockMovement.create, 0 emitStockMoved findUnique
      assert.strictEqual(
        db.counts["product.findUnique"],
        1,
        "ADJUST_STOCK should do 1 product.findUnique in resolveProduct and 0 in emitStockMoved"
      );
      assert.strictEqual(
        db.counts["product.findFirst"] ?? 0,
        0,
        "ADJUST_STOCK should do 0 redundant product.findFirst in applyStockOp"
      );
      assert.strictEqual(db.counts["product.update"], 1);
      assert.strictEqual(db.counts["stockMovement.create"], 1);
      assert.strictEqual(
        db.totalQueries(),
        3,
        `Expected 3 total queries for exact ADJUST_STOCK, got ${db.totalQueries()}`
      );
    }
  }

  // ─── Workload 5: Matching precedence, lean resolveProduct fallback & partial seed ─
  {
    const db = new MockPrismaHarness();
    const service = new InventoryService(db.asPrisma());

    // Pre-create 1 product from kirana template to verify partial seed
    await service.createProduct("store-partial", {
      sku: "atta-1kg",
      name: "Custom Merchant Atta 1kg",
      sellPrice: 60,
      openingStock: 10,
    });
    db.resetCounts();

    const partialRes = await service.seedFromTemplate("store-partial", "kirana");
    assert.deepStrictEqual(
      partialRes,
      { created: 11, skipped: 1 },
      "Partial seed should create 11 and skip 1"
    );
    assert.strictEqual(
      db.products.find((p) => p.sku === "atta-1kg")!.name,
      "Custom Merchant Atta 1kg",
      "Partial seed must not overwrite existing merchant product"
    );
    if (!isBaselineMode) {
      assert(
        db.totalQueries() <= 3,
        `Partial seedFromTemplate should run <= 3 queries, got ${db.totalQueries()}`
      );
    }

    // Precedence test: exact SKU > normalized SKU > name substring
    const dbMatch = new MockPrismaHarness();
    const matchService = new InventoryService(dbMatch.asPrisma());
    await matchService.createProduct("store-match", {
      sku: "other-1",
      name: "Special ABC-123 Pack",
      openingStock: 5,
    });
    await matchService.createProduct("store-match", {
      sku: "ABC-123",
      name: "Alpha Box",
      openingStock: 5,
    });
    await matchService.createProduct("store-match", {
      sku: "abc123",
      name: "Exact Lowercase Box",
      openingStock: 5,
    });
    dbMatch.resetCounts();

    const catalog = await matchService.loadActiveCatalog("store-match");
    assert.strictEqual(
      catalog.match("abc123")?.sku,
      "abc123",
      "Exact SKU must win over normalized SKU and name"
    );
    assert.strictEqual(
      catalog.match("abc_123")?.sku,
      "ABC-123",
      "Normalized SKU must win over name substring"
    );
    assert.strictEqual(
      catalog.match("special abc")?.sku,
      "other-1",
      "Case-insensitive name substring must match when SKU does not"
    );

    // Verify resolveProduct fallback also uses lean 6-column projection
    dbMatch.resetCounts();
    const resolved = await matchService.resolveProduct("store-match", undefined, "special abc");
    assert.strictEqual(resolved?.sku, "other-1");
    if (!isBaselineMode) {
      assert.deepStrictEqual(
        dbMatch.productFindManyColumnCounts,
        [6],
        "resolveProduct fallback findMany must select 6 columns"
      );
    }
  }

  console.log(
    `\n🎉 Inventory Waterfall Suite (${isBaselineMode ? "BASELINE" : "VERIFY"}) COMPLETED!\n`
  );
}

runWorkloads().catch((err) => {
  console.error("❌ Inventory Waterfall Suite FAILED:", err);
  process.exit(1);
});
