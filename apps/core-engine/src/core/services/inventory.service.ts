/**
 * InventoryService — deterministic stock engine.
 *
 * All agents (voice, OCR, photo, chat, app) go through this single service.
 * Business state never depends on an LLM's arithmetic: agents extract intent,
 * this service applies it deterministically and emits events.
 */

import { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { getTemplate } from '../templates/business-templates';
import {
  LedgerService,
  StockOpInput,
  AdjustStockInput,
  StockOpResult,
  CreateProductInput,
  ResolvedProduct,
  LEAN_PRODUCT_SELECT,
} from './ledger.service';

export { LEAN_PRODUCT_SELECT };
export type { StockOpInput, AdjustStockInput, StockOpResult, ResolvedProduct };

export const BulkImportItemSchema = z.object({
  rowNumber: z.number().int().positive().optional(),
  sku: z.string().trim().min(1, 'SKU is required').max(120),
  name: z.string().trim().min(1, 'Item Name is required').max(255),
  category: z.string().trim().max(120).optional(),
  unit: z.string().trim().min(1).max(40).optional(),
  costPrice: z.number().finite().min(0, 'Cost Price must be >= 0').optional(),
  sellPrice: z.number().finite().min(0, 'Sell Price must be >= 0').optional(),
  taxRate: z.number().finite().min(0, 'Tax Rate must be >= 0').max(100, 'Tax Rate must be <= 100').optional(),
  openingStock: z.number().finite().min(0, 'Opening Stock must be >= 0').optional(),
  lowStockAlert: z.number().finite().min(0, 'Low Stock Alert must be >= 0').optional(),
  hsn: z.string().trim().max(40).optional(),
  barcode: z.string().trim().max(120).optional(),
  isService: z.boolean().optional(),
});

export const BulkImportRequestSchema = z.object({
  items: z.array(BulkImportItemSchema).min(1, 'At least one item is required').max(500, 'Maximum 500 items per batch'),
  overwriteStock: z.boolean().optional().default(false),
});

export type BulkImportItemInput = z.infer<typeof BulkImportItemSchema>;

export interface BulkImportOptions {
  overwriteStock?: boolean;
}

export interface BulkImportRowError {
  row?: number;
  sku?: string;
  message: string;
}

export interface BulkImportResult {
  created: number;
  updated: number;
  skipped: number;
  errors: BulkImportRowError[];
}

export interface ActiveCatalog {
  match(skuOrName: string): ResolvedProduct | null;
  updateStock(productId: string, newBalance: number): void;
  add(product: ResolvedProduct): void;
}

function normalizeSku(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function toResolvedProduct(row: {
  id: string;
  sku: string;
  name: string;
  currentStock: unknown;
  lowStockAlert: unknown;
  isService: boolean;
}): ResolvedProduct {
  return {
    id: row.id,
    sku: row.sku,
    name: row.name,
    currentStock: Number(row.currentStock),
    lowStockAlert: Number(row.lowStockAlert),
    isService: row.isService,
  };
}

export const ProductEditSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  category: z.string().max(100).optional(),
  unit: z.string().max(32).optional(),
  costPrice: z.number().nonnegative().optional(),
  sellPrice: z.number().nonnegative().optional(),
  taxRate: z.number().min(0).max(100).optional(),
  lowStockAlert: z.number().nonnegative().optional(),
  barcode: z.string().max(128).optional(),
  imageUrl: z.string().url().max(2048).optional(),
  isActive: z.boolean().optional(),
  metadata: z.record(z.unknown()).optional(),
});

export const StrictProductEditSchema = ProductEditSchema.strict();

export type ProductEditInput = z.infer<typeof ProductEditSchema>;

export class InventoryService {
  private readonly ledger: LedgerService;

  constructor(private prisma: PrismaClient, ledger?: LedgerService) {
    this.ledger = ledger ?? new LedgerService(prisma);
  }

  /**
   * Seed a store's catalog from a business template. Idempotent per SKU:
   * re-running will not duplicate or overwrite merchant edits.
   */
  async seedFromTemplate(storeId: string, templateKey: string): Promise<{ created: number; skipped: number }> {
    const template = getTemplate(templateKey);
    if (!template) throw new Error(`Unknown template: ${templateKey}`);

    return this.ledger.seedProductsFromTemplate(storeId, template.key, template.name, template.skus);
  }

  /** Apply one stock operation atomically with row-level lock and record the movement. */
  async applyStockOp(input: StockOpInput): Promise<StockOpResult> {
    return this.ledger.applyStockOp(input);
  }

  /** Atomically adjust a product's stock to targetStock inside a locked transaction. */
  async adjustStock(input: AdjustStockInput): Promise<StockOpResult> {
    return this.ledger.adjustStock(input);
  }

  /** Create a product from any channel (merchant form, voice note, OCR line item). */
  async createProduct(storeId: string, data: CreateProductInput) {
    return this.ledger.createProduct(storeId, data);
  }

  /** Edit allowlisted product fields — used by app UI and by AI "edit" intents. */
  async editProduct(productId: string, patch: ProductEditInput) {
    const parsed = ProductEditSchema.parse(patch);
    return this.ledger.editProduct(productId, parsed as never);
  }

  /** Soft-delete (keeps ledger history intact). */
  async archiveProduct(productId: string) {
    return this.ledger.archiveProduct(productId);
  }

  /** Fuzzy SKU/name match so voice & OCR channels can reference products loosely. */
  async resolveProduct(storeId: string, productId?: string, sku?: string): Promise<ResolvedProduct | null> {
    if (productId) {
      const found = await this.prisma.product.findFirst({
        where: { id: productId, storeId },
        select: LEAN_PRODUCT_SELECT,
      });
      return found ? toResolvedProduct(found) : null;
    }
    if (sku) {
      const exact = await this.prisma.product.findUnique({
        where: { storeId_sku: { storeId, sku } },
        select: LEAN_PRODUCT_SELECT,
      });
      if (exact) return toResolvedProduct(exact);
      const normalized = normalizeSku(sku);
      const candidates = await this.prisma.product.findMany({
        where: { storeId, isActive: true },
        select: LEAN_PRODUCT_SELECT,
      });
      const byNormalized = candidates.find((p) => normalizeSku(p.sku) === normalized);
      if (byNormalized) return toResolvedProduct(byNormalized);
      const lower = sku.toLowerCase();
      const byName = candidates.find((p) => p.name.toLowerCase().includes(lower));
      return byName ? toResolvedProduct(byName) : null;
    }
    return null;
  }

  /**
   * Load all active products for a store once using a lean 6-column projection
   * and return an in-memory matcher preserving resolveProduct precedence:
   * exact SKU -> normalized alphanumeric SKU -> case-insensitive name substring.
   */
  async loadActiveCatalog(storeId: string): Promise<ActiveCatalog> {
    const rows = await this.prisma.product.findMany({
      where: { storeId, isActive: true },
      select: LEAN_PRODUCT_SELECT,
    });

    const products: ResolvedProduct[] = [];
    const byId = new Map<string, ResolvedProduct>();
    const bySku = new Map<string, ResolvedProduct>();
    const byNormalizedSku = new Map<string, ResolvedProduct>();

    const indexProduct = (p: ResolvedProduct): void => {
      const existing = byId.get(p.id);
      if (existing) {
        existing.sku = p.sku;
        existing.name = p.name;
        existing.currentStock = p.currentStock;
        existing.lowStockAlert = p.lowStockAlert;
        existing.isService = p.isService;
        bySku.set(existing.sku, existing);
        const norm = normalizeSku(existing.sku);
        if (!byNormalizedSku.has(norm)) byNormalizedSku.set(norm, existing);
        return;
      }

      const entry: ResolvedProduct = {
        id: p.id,
        sku: p.sku,
        name: p.name,
        currentStock: p.currentStock,
        lowStockAlert: p.lowStockAlert,
        isService: p.isService,
      };
      products.push(entry);
      byId.set(entry.id, entry);
      bySku.set(entry.sku, entry);
      const norm = normalizeSku(entry.sku);
      if (!byNormalizedSku.has(norm)) byNormalizedSku.set(norm, entry);
    };

    for (const row of rows) {
      indexProduct(toResolvedProduct(row));
    }

    return {
      match(skuOrName: string): ResolvedProduct | null {
        if (!skuOrName) return null;
        const exact = bySku.get(skuOrName);
        if (exact) return exact;
        const byNorm = byNormalizedSku.get(normalizeSku(skuOrName));
        if (byNorm) return byNorm;
        const lower = skuOrName.toLowerCase();
        return products.find((p) => p.name.toLowerCase().includes(lower)) ?? null;
      },
      updateStock(productId: string, newBalance: number): void {
        const entry = byId.get(productId);
        if (entry) entry.currentStock = newBalance;
      },
      add(product: ResolvedProduct): void {
        indexProduct(product);
      },
    };
  }

  /** Low-stock report used by alerts agent. */
  async lowStockProducts(storeId: string) {
    const products = await this.prisma.product.findMany({
      where: { storeId, isActive: true, isService: false },
    });
    return products.filter((p) => Number(p.currentStock) <= Number(p.lowStockAlert));
  }

  /**
   * Idempotently upsert a batch of products for a store inside a Prisma transaction.
   *
   * - New SKUs are created and receive an OPENING StockMovement if openingStock > 0.
   * - Existing SKUs preserve currentStock/openingStock unless overwriteStock is true.
   * - Identical re-imports are counted as skipped with zero duplicate rows or OPENING movements.
   * - Any invalid payload item throws inside the transaction so all writes roll back atomically.
   */
  async bulkImportProducts(
    storeId: string,
    items: BulkImportItemInput[],
    options: BulkImportOptions = {},
  ): Promise<BulkImportResult> {
    if (!storeId || !storeId.trim()) {
      throw new Error('storeId is required');
    }

    const parsed = BulkImportRequestSchema.parse({
      items,
      overwriteStock: options.overwriteStock ?? false,
    });

    const overwriteStock = parsed.overwriteStock;

    return this.prisma.$transaction(async (tx) => {
      let created = 0;
      let updated = 0;
      let skipped = 0;
      const errors: BulkImportRowError[] = [];

      for (const item of parsed.items) {
        const sku = item.sku.trim();
        const name = item.name.trim();
        const unit = item.unit?.trim() || 'pcs';
        const category = item.category?.trim() || null;
        const hsn = item.hsn?.trim() || null;
        const barcode = item.barcode?.trim() || null;
        const costPrice = item.costPrice ?? 0;
        const sellPrice = item.sellPrice ?? 0;
        const taxRate = item.taxRate ?? 0;
        const openingStock = item.openingStock ?? 0;
        const lowStockAlert = item.lowStockAlert ?? 5;
        const isService = item.isService ?? false;

        const existing = await tx.product.findUnique({
          where: { storeId_sku: { storeId, sku } },
        });

        if (!existing) {
          const product = await tx.product.upsert({
            where: { storeId_sku: { storeId, sku } },
            create: {
              storeId,
              sku,
              name,
              category,
              unit,
              costPrice,
              sellPrice,
              taxRate,
              openingStock,
              currentStock: openingStock,
              lowStockAlert,
              hsn,
              barcode,
              isService,
              source: 'IMPORT',
              isActive: true,
            },
            update: {
              name,
              category,
              unit,
              costPrice,
              sellPrice,
              taxRate,
              lowStockAlert,
              hsn,
              barcode,
              isService,
              isActive: true,
            },
          });

          if (openingStock > 0) {
            await tx.stockMovement.create({
              data: {
                storeId,
                productId: product.id,
                type: 'OPENING',
                quantity: openingStock,
                balance: openingStock,
                refType: 'MANUAL',
                source: 'APP',
                note: 'Opening stock from bulk catalog import',
              },
            });
          }

          created++;
          continue;
        }

        const existingCostPrice = Number(existing.costPrice);
        const existingSellPrice = Number(existing.sellPrice);
        const existingTaxRate = Number(existing.taxRate);
        const existingLowStockAlert = Number(existing.lowStockAlert);
        const existingCurrentStock = Number(existing.currentStock);

        const nextCategory = item.category !== undefined ? category : existing.category;
        const nextUnit = item.unit !== undefined ? unit : existing.unit;
        const nextCostPrice = item.costPrice !== undefined ? costPrice : existingCostPrice;
        const nextSellPrice = item.sellPrice !== undefined ? sellPrice : existingSellPrice;
        const nextTaxRate = item.taxRate !== undefined ? taxRate : existingTaxRate;
        const nextLowStockAlert = item.lowStockAlert !== undefined ? lowStockAlert : existingLowStockAlert;
        const nextHsn = item.hsn !== undefined ? hsn : existing.hsn;
        const nextBarcode = item.barcode !== undefined ? barcode : existing.barcode;
        const nextIsService = item.isService !== undefined ? isService : existing.isService;
        const stockShouldChange =
          overwriteStock && item.openingStock !== undefined && item.openingStock !== existingCurrentStock;

        const hasFieldChanges =
          existing.name !== name ||
          existing.category !== nextCategory ||
          existing.unit !== nextUnit ||
          existingCostPrice !== nextCostPrice ||
          existingSellPrice !== nextSellPrice ||
          existingTaxRate !== nextTaxRate ||
          existingLowStockAlert !== nextLowStockAlert ||
          existing.hsn !== nextHsn ||
          existing.barcode !== nextBarcode ||
          existing.isService !== nextIsService ||
          !existing.isActive ||
          stockShouldChange;

        if (!hasFieldChanges) {
          skipped++;
          continue;
        }

        const updateData: Record<string, unknown> = {
          name,
          category: nextCategory,
          unit: nextUnit,
          costPrice: nextCostPrice,
          sellPrice: nextSellPrice,
          taxRate: nextTaxRate,
          lowStockAlert: nextLowStockAlert,
          hsn: nextHsn,
          barcode: nextBarcode,
          isService: nextIsService,
          isActive: true,
        };

        if (stockShouldChange) {
          updateData.currentStock = openingStock;
        }

        const updatedProduct = await tx.product.upsert({
          where: { storeId_sku: { storeId, sku } },
          create: {
            storeId,
            sku,
            name,
            category: nextCategory,
            unit: nextUnit,
            costPrice: nextCostPrice,
            sellPrice: nextSellPrice,
            taxRate: nextTaxRate,
            openingStock,
            currentStock: openingStock,
            lowStockAlert: nextLowStockAlert,
            hsn: nextHsn,
            barcode: nextBarcode,
            isService: nextIsService,
            source: 'IMPORT',
            isActive: true,
          },
          update: updateData as any,
        });

        if (stockShouldChange) {
          const delta = openingStock - existingCurrentStock;
          await tx.stockMovement.create({
            data: {
              storeId,
              productId: updatedProduct.id,
              type: 'ADJUSTMENT',
              quantity: delta,
              balance: openingStock,
              refType: 'MANUAL',
              source: 'APP',
              note: 'Stock overwritten via bulk catalog import',
            },
          });
        }

        updated++;
      }

      return { created, updated, skipped, errors };
    });
  }

  /** Full stock snapshot for app display / reports. */
  async stockSnapshot(storeId: string) {
    return this.prisma.product.findMany({
      where: { storeId, isActive: true },
      orderBy: [{ category: 'asc' }, { name: 'asc' }],
    });
  }
}
