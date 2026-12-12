import assert from "assert";
import express from "express";
import http from "http";
import type { PrismaClient } from "@prisma/client";
import { InventoryService } from "../src/core/services/inventory.service";
import { createAppRoutes } from "../src/api/routes/app.routes";
import { signMerchantToken } from "../src/api/middleware/auth.middleware";

interface MockProduct {
  id: string;
  storeId: string;
  sku: string;
  name: string;
  hsn: string | null;
  category: string | null;
  unit: string;
  costPrice: number;
  sellPrice: number;
  taxRate: number;
  openingStock: number;
  currentStock: number;
  lowStockAlert: number;
  barcode: string | null;
  isService: boolean;
  source: string;
  isActive: boolean;
}

interface MockStockMovement {
  id: string;
  storeId: string;
  productId: string | null;
  type: string;
  quantity: number;
  balance: number | null;
  refType: string | null;
  source: string;
  note: string | null;
}

/**
 * In-memory transactional Prisma stub implementing product.findUnique,
 * product.findMany, product.upsert, stockMovement.create, and $transaction
 * with full rollback semantics on error.
 */
function createTransactionalMockPrisma(options?: { failOnSku?: string }) {
  const db: { products: MockProduct[]; movements: MockStockMovement[] } = {
    products: [],
    movements: [],
  };
  let idCounter = 1;

  const buildClient = (state: { products: MockProduct[]; movements: MockStockMovement[] }) => ({
    product: {
      findUnique: async ({
        where,
      }: {
        where: { storeId_sku: { storeId: string; sku: string } };
      }) => {
        const { storeId, sku } = where.storeId_sku;
        return state.products.find((p) => p.storeId === storeId && p.sku === sku) ?? null;
      },
      findMany: async ({ where }: { where?: { storeId?: string; isActive?: boolean } }) => {
        return state.products.filter((p) => {
          if (where?.storeId && p.storeId !== where.storeId) return false;
          if (where?.isActive !== undefined && p.isActive !== where.isActive) return false;
          return true;
        });
      },
      upsert: async ({
        where,
        create,
        update,
      }: {
        where: { storeId_sku: { storeId: string; sku: string } };
        create: Partial<MockProduct> & { storeId: string; sku: string; name: string };
        update: Partial<MockProduct>;
      }) => {
        const { storeId, sku } = where.storeId_sku;
        if (options?.failOnSku && sku === options.failOnSku) {
          throw new Error(`Simulated DB write failure for SKU ${sku}`);
        }
        const idx = state.products.findIndex((p) => p.storeId === storeId && p.sku === sku);
        if (idx >= 0) {
          state.products[idx] = { ...state.products[idx], ...update };
          return state.products[idx];
        }
        const created: MockProduct = {
          id: `prod_${idCounter++}`,
          storeId: create.storeId,
          sku: create.sku,
          name: create.name,
          hsn: create.hsn ?? null,
          category: create.category ?? null,
          unit: create.unit ?? "pcs",
          costPrice: create.costPrice ?? 0,
          sellPrice: create.sellPrice ?? 0,
          taxRate: create.taxRate ?? 0,
          openingStock: create.openingStock ?? 0,
          currentStock: create.currentStock ?? 0,
          lowStockAlert: create.lowStockAlert ?? 5,
          barcode: create.barcode ?? null,
          isService: create.isService ?? false,
          source: create.source ?? "IMPORT",
          isActive: create.isActive ?? true,
        };
        state.products.push(created);
        return created;
      },
    },
    stockMovement: {
      create: async ({
        data,
      }: {
        data: Partial<MockStockMovement> & { storeId: string; type: string; quantity: number };
      }) => {
        const movement: MockStockMovement = {
          id: `mov_${idCounter++}`,
          storeId: data.storeId,
          productId: data.productId ?? null,
          type: data.type,
          quantity: data.quantity,
          balance: data.balance ?? null,
          refType: data.refType ?? null,
          source: data.source ?? "APP",
          note: data.note ?? null,
        };
        state.movements.push(movement);
        return movement;
      },
    },
  });

  type MockTxClient = ReturnType<typeof buildClient>;

  const prisma = {
    ...buildClient(db),
    $transaction: async <T>(fn: (tx: MockTxClient) => Promise<T>): Promise<T> => {
      // Clone state before transaction; commit only if fn resolves
      const snapshot = {
        products: db.products.map((p) => ({ ...p })),
        movements: db.movements.map((m) => ({ ...m })),
      };
      const tx = buildClient(snapshot);
      const result = await fn(tx);
      db.products = snapshot.products;
      db.movements = snapshot.movements;
      return result;
    },
    __state: () => ({ products: db.products, movements: db.movements }),
  };

  return prisma as unknown as PrismaClient & {
    __state: () => { products: MockProduct[]; movements: MockStockMovement[] };
  };
}

interface HttpJsonBody {
  success?: boolean;
  created?: number;
  inventory?: Array<{ sku: string }>;
  [key: string]: unknown;
}

async function runHttpRequest(
  server: http.Server,
  method: string,
  path: string,
  body?: unknown,
  headers?: Record<string, string>
): Promise<{ status: number; body: HttpJsonBody }> {
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Invalid server address");

  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : undefined;
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: address.port,
        path,
        method,
        headers: {
          ...(payload
            ? {
                "Content-Type": "application/json",
                "Content-Length": String(Buffer.byteLength(payload)),
              }
            : {}),
          ...(headers ?? {}),
        },
      },
      (res) => {
        let raw = "";
        res.on("data", (chunk) => (raw += chunk));
        res.on("end", () => {
          try {
            resolve({ status: res.statusCode ?? 0, body: JSON.parse(raw) });
          } catch {
            resolve({ status: res.statusCode ?? 0, body: raw });
          }
        });
      }
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function main() {
  console.log("🧪 Starting Bulk Catalog Import Test Suite...\n");

  // 1. Initial import creates products + OPENING StockMovements only for positive openingStock
  {
    const prisma = createTransactionalMockPrisma();
    const service = new InventoryService(prisma);

    const res = await service.bulkImportProducts("store_1", [
      {
        sku: "KIR-001",
        name: "Tata Salt 1kg",
        category: "Staples",
        unit: "pcs",
        costPrice: 24,
        sellPrice: 28,
        taxRate: 0,
        openingStock: 45,
        lowStockAlert: 10,
        hsn: "25010010",
      },
      {
        sku: "KIR-002",
        name: "Amul Gold 500ml",
        category: "Dairy",
        unit: "pcs",
        costPrice: 31,
        sellPrice: 34,
        taxRate: 0,
        openingStock: 0,
      },
    ]);

    assert.strictEqual(res.created, 2);
    assert.strictEqual(res.updated, 0);
    assert.strictEqual(res.skipped, 0);
    assert.strictEqual(res.errors.length, 0);

    const { products, movements } = prisma.__state();
    assert.strictEqual(products.length, 2);
    assert.strictEqual(
      movements.length,
      1,
      "Only positive openingStock should create OPENING movement"
    );
    assert.strictEqual(movements[0].type, "OPENING");
    assert.strictEqual(movements[0].quantity, 45);
    assert.strictEqual(movements[0].balance, 45);
    console.log("✓ Test 1 passed: Initial batch import creates products & OPENING stock movements");

    // 2. Idempotent re-import of identical batch produces zero duplicates & zero extra OPENING movements
    const res2 = await service.bulkImportProducts("store_1", [
      {
        sku: "KIR-001",
        name: "Tata Salt 1kg",
        category: "Staples",
        unit: "pcs",
        costPrice: 24,
        sellPrice: 28,
        taxRate: 0,
        openingStock: 45,
        lowStockAlert: 10,
        hsn: "25010010",
      },
      {
        sku: "KIR-002",
        name: "Amul Gold 500ml",
        category: "Dairy",
        unit: "pcs",
        costPrice: 31,
        sellPrice: 34,
        taxRate: 0,
        openingStock: 0,
      },
    ]);

    assert.strictEqual(res2.created, 0);
    assert.strictEqual(res2.updated, 0);
    assert.strictEqual(res2.skipped, 2);
    assert.strictEqual(prisma.__state().products.length, 2, "Zero duplicate (storeId, sku) rows");
    assert.strictEqual(
      prisma.__state().movements.length,
      1,
      "Zero duplicate OPENING stock movements"
    );
    console.log(
      "✓ Test 2 passed: Re-importing identical batch is idempotent with zero duplicate movements"
    );

    // 3. Updating existing SKU preserves currentStock when overwriteStock is false
    const res3 = await service.bulkImportProducts("store_1", [
      {
        sku: "KIR-001",
        name: "Tata Salt 1kg",
        sellPrice: 30,
        openingStock: 999,
      },
    ]);

    assert.strictEqual(res3.created, 0);
    assert.strictEqual(res3.updated, 1);
    const salt = prisma.__state().products.find((p: MockProduct) => p.sku === "KIR-001");
    assert.strictEqual(salt.sellPrice, 30);
    assert.strictEqual(
      salt.currentStock,
      45,
      "Existing stock must be preserved when overwriteStock=false"
    );
    assert.strictEqual(
      prisma.__state().movements.length,
      1,
      "No extra movement when stock is preserved"
    );
    console.log("✓ Test 3 passed: Existing stock preserved on update when overwriteStock=false");

    // 4. Updating existing SKU with overwriteStock=true updates stock and records ADJUSTMENT (not OPENING)
    const res4 = await service.bulkImportProducts(
      "store_1",
      [
        {
          sku: "KIR-001",
          name: "Tata Salt 1kg",
          sellPrice: 30,
          openingStock: 60,
        },
      ],
      { overwriteStock: true }
    );

    assert.strictEqual(res4.updated, 1);
    const saltAfter = prisma.__state().products.find((p: MockProduct) => p.sku === "KIR-001");
    assert.strictEqual(saltAfter.currentStock, 60);
    assert.strictEqual(prisma.__state().movements.length, 2);
    assert.strictEqual(prisma.__state().movements[1].type, "ADJUSTMENT");
    assert.strictEqual(prisma.__state().movements[1].quantity, 15);
    assert.strictEqual(prisma.__state().movements[1].balance, 60);
    console.log(
      "✓ Test 4 passed: overwriteStock=true updates currentStock with ADJUSTMENT movement"
    );
  }

  // 5. Transaction rollback on mid-batch DB error and on invalid payload
  {
    const prisma = createTransactionalMockPrisma({ failOnSku: "BAD-SKU" });
    const service = new InventoryService(prisma);

    await assert.rejects(
      () =>
        service.bulkImportProducts("store_rollback", [
          { sku: "GOOD-1", name: "Valid Item 1", costPrice: 10, sellPrice: 15, openingStock: 20 },
          {
            sku: "BAD-SKU",
            name: "Triggers DB Error",
            costPrice: 10,
            sellPrice: 15,
            openingStock: 5,
          },
        ]),
      /Simulated DB write failure/
    );

    assert.strictEqual(
      prisma.__state().products.length,
      0,
      "Transaction rollback must leave 0 products"
    );
    assert.strictEqual(
      prisma.__state().movements.length,
      0,
      "Transaction rollback must leave 0 movements"
    );

    await assert.rejects(
      () =>
        service.bulkImportProducts("store_rollback", [
          { sku: "GOOD-2", name: "Valid Item", costPrice: -5, sellPrice: 15 },
        ]),
      /Cost Price must be >= 0/
    );
    assert.strictEqual(
      prisma.__state().products.length,
      0,
      "Invalid payload must not write any products"
    );
    console.log(
      "✓ Test 5 passed: Transaction rolls back atomically on DB error or invalid payload"
    );
  }

  // 6. Express API route POST /api/stores/:storeId/inventory/bulk-import & GET /api/stores/:storeId/inventory
  {
    const prevJwtSecret = process.env.JWT_SECRET;
    const jwtSecret = "bulk-import-test-secret-key-32-chars!!";
    process.env.JWT_SECRET = jwtSecret;
    const authHeaders = {
      Authorization: `Bearer ${signMerchantToken({ sub: "merchant_api", storeId: "store_api" }, jwtSecret)}`,
    };

    const prisma = createTransactionalMockPrisma();
    const app = express();
    app.use(express.json());
    app.use("/api", createAppRoutes({ route: async () => {} } as never, prisma));

    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });

    try {
      const unauthRes = await runHttpRequest(
        server,
        "POST",
        "/api/stores/store_api/inventory/bulk-import",
        {
          items: [{ sku: "API-001", name: "Unauth Item", sellPrice: 20 }],
        }
      );
      assert.strictEqual(unauthRes.status, 401);

      const forbiddenRes = await runHttpRequest(
        server,
        "POST",
        "/api/stores/other_store/inventory/bulk-import",
        { items: [{ sku: "API-001", name: "Other Store Item", sellPrice: 20 }] },
        authHeaders
      );
      assert.strictEqual(forbiddenRes.status, 403);

      const badRes = await runHttpRequest(
        server,
        "POST",
        "/api/stores/store_api/inventory/bulk-import",
        { items: [{ sku: "", name: "No SKU", sellPrice: 20 }] },
        authHeaders
      );
      assert.strictEqual(badRes.status, 400);
      assert.strictEqual(badRes.body.success, false);

      const goodRes = await runHttpRequest(
        server,
        "POST",
        "/api/stores/store_api/inventory/bulk-import",
        {
          items: [
            {
              sku: "API-001",
              name: "Aashirvaad Atta 5kg",
              unit: "bag",
              costPrice: 215,
              sellPrice: 245,
              openingStock: 12,
            },
            {
              sku: "API-002",
              name: "Fortune Oil 1L",
              unit: "ltr",
              costPrice: 128,
              sellPrice: 145,
              openingStock: 18,
            },
          ],
        },
        authHeaders
      );
      assert.strictEqual(goodRes.status, 200);
      assert.strictEqual(goodRes.body.success, true);
      assert.strictEqual(goodRes.body.created, 2);

      const invRes = await runHttpRequest(
        server,
        "GET",
        "/api/stores/store_api/inventory",
        undefined,
        authHeaders
      );
      assert.strictEqual(invRes.status, 200);
      assert.strictEqual(invRes.body.success, true);
      assert.strictEqual(invRes.body.inventory.length, 2);
      assert.strictEqual(invRes.body.inventory[0].sku, "API-001");
      console.log(
        "✓ Test 6 passed: Express bulk-import & inventory GET routes verified end-to-end"
      );
    } finally {
      server.close();
      if (prevJwtSecret === undefined) {
        delete process.env.JWT_SECRET;
      } else {
        process.env.JWT_SECRET = prevJwtSecret;
      }
    }
  }

  console.log("\n🎉 All Bulk Catalog Import tests PASSED!");
}

main().catch((err) => {
  console.error("❌ Bulk Catalog Import test failed:", err);
  process.exit(1);
});
