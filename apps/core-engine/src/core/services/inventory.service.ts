/**
 * InventoryService — deterministic stock engine.
 *
 * All agents (voice, OCR, photo, chat, app) go through this single service.
 * Business state never depends on an LLM's arithmetic: agents extract intent,
 * this service applies it deterministically and emits events.
 */

import { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { getTemplate, BusinessTemplateDef } from '../templates/business-templates';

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

export const LEAN_PRODUCT_SELECT = {
  id: true,
  sku: true,
  name: true,
  currentStock: true,
  lowStockAlert: true,
  isService: true,
} as const;

export interface ResolvedProduct {
  id: string;
  sku: string;
  name: string;
  currentStock: number;
  lowStockAlert: number;
  isService: boolean;
}

export interface ActiveCatalog {
  match(skuOrName: string): ResolvedProduct | null;
  updateStock(productId: string, newBalance: number): void;
  add(product: ResolvedProduct): void;
}

function normalizeSku(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

export interface StockOpInput {
  storeId: string;
  productId?: string;
  sku?: string;               // alternative lookup key
  resolvedProduct?: ResolvedProduct; // pre-resolved product to skip redundant lookup
  quantity: number;           // signed: + in, - out
  type: 'PURCHASE_IN' | 'SALE_OUT' | 'ADJUSTMENT' | 'RETURN' | 'OPENING';
  source?: string;            // APP | WHATSAPP | VOICE | OCR | PHOTO | SYSTEM
  confidence?: number;
  eventId?: string;
  refType?: string;
  refId?: string;
  note?: string;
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
  constructor(private prisma: PrismaClient) {}

  /**
   * Seed a store's catalog from a business template. Idempotent per SKU:
   * re-running will not duplicate or overwrite merchant edits.
   */
  async seedFromTemplate(storeId: string, templateKey: string): Promise<{ created: number; skipped: number }> {
    const template = getTemplate(templateKey);
    if (!template) throw new Error(`Unknown template: ${templateKey}`);

    const skus = template.skus.map((s) => s.sku);
    const existing = await this.prisma.product.findMany({
      where: { storeId, sku: { in: skus } },
      select: { sku: true },
    });
    const existingSkus = new Set(existing.map((p) => p.sku));
    const missing = template.skus.filter((s) => !existingSkus.has(s.sku));

    if (missing.length === 0) {
      return { created: 0, skipped: template.skus.length };
    }

    const createdProducts = await this.prisma.product.createManyAndReturn({
      data: missing.map((sku) => ({
        storeId,
        sku: sku.sku,
        name: sku.name,
        category: sku.category,
        unit: sku.unit,
        costPrice: sku.costPrice,
        sellPrice: sku.sellPrice,
        taxRate: sku.taxRate,
        openingStock: sku.openingStock,
        currentStock: sku.openingStock,
        lowStockAlert: sku.lowStockAlert,
        isService: sku.isService ?? false,
        source: 'TEMPLATE',
        metadata: { templateKey: template.key, editable: true },
      })),
      skipDuplicates: true,
      select: { id: true, sku: true, openingStock: true },
    });

    const openingMovements = createdProducts
      .filter((p) => p.openingStock > 0)
      .map((p) => ({
        storeId,
        productId: p.id,
        type: 'OPENING',
        quantity: p.openingStock,
        balance: p.openingStock,
        source: 'SYSTEM',
        note: `Opening stock from template "${template.name}"`,
      }));

    if (openingMovements.length > 0) {
      await this.prisma.stockMovement.createMany({ data: openingMovements });
    }

    const created = createdProducts.length;
    return { created, skipped: template.skus.length - created };
  }

  /** Apply one stock operation atomically and record the movement. */
  async applyStockOp(input: StockOpInput): Promise<{ productId: string; sku: string; name: string; balance: number; lowStock: boolean }> {
    if (!input.quantity || input.quantity === 0) throw new Error('quantity must be non-zero');

    const product = input.resolvedProduct ?? await this.resolveProduct(input.storeId, input.productId, input.sku);
    if (!product) throw new Error(`Product not found (storeId=${input.storeId}, sku=${input.sku ?? input.productId})`);

    const delta = input.type === 'SALE_OUT' ? -Math.abs(input.quantity) : input.quantity;

    const updated = await this.prisma.product.update({
      where: { id: product.id },
      data: { currentStock: { increment: delta } },
    });

    await this.prisma.stockMovement.create({
      data: {
        storeId: input.storeId,
        productId: product.id,
        type: input.type,
        quantity: delta,
        balance: updated.currentStock,
        source: input.source ?? 'SYSTEM',
        confidence: input.confidence,
        eventId: input.eventId,
        refType: input.refType,
        refId: input.refId,
        note: input.note,
      },
    });

    return {
      productId: product.id,
      sku: updated.sku ?? product.sku,
      name: updated.name ?? product.name,
      balance: updated.currentStock,
      lowStock: updated.currentStock <= updated.lowStockAlert && !updated.isService,
    };
  }

  /** Create a product from any channel (merchant form, voice note, OCR line item). */
  async createProduct(storeId: string, data: {
    sku: string; name: string; unit?: string; category?: string;
    costPrice?: number; sellPrice?: number; taxRate?: number;
    openingStock?: number; lowStockAlert?: number; isService?: boolean;
    source?: string; confidence?: number; imageUrl?: string; barcode?: string;
  }) {
    const product = await this.prisma.product.upsert({
      where: { storeId_sku: { storeId, sku: data.sku } },
      update: { ...data, storeId: undefined as never },
      create: {
        storeId,
        sku: data.sku,
        name: data.name,
        unit: data.unit ?? 'pcs',
        category: data.category,
        costPrice: data.costPrice ?? 0,
        sellPrice: data.sellPrice ?? 0,
        taxRate: data.taxRate ?? 0,
        openingStock: data.openingStock ?? 0,
        currentStock: data.openingStock ?? 0,
        lowStockAlert: data.lowStockAlert ?? 5,
        isService: data.isService ?? false,
        source: data.source ?? 'MANUAL',
        confidence: data.confidence,
        imageUrl: data.imageUrl,
        barcode: data.barcode,
      },
    });
    return product;
  }

  /** Edit allowlisted product fields with strict tenant storeId ownership enforcement. */
  async editProduct(productId: string, storeId: string, patch: ProductEditInput) {
    const existing = await this.prisma.product.findUnique({ where: { id: productId } });
    if (!existing) {
      const err = new Error('Product not found');
      (err as any).statusCode = 404;
      throw err;
    }
    if (existing.storeId !== storeId) {
      const err = new Error('Cross-tenant product update denied');
      (err as any).statusCode = 403;
      throw err;
    }

    const parsed = ProductEditSchema.parse(patch);
    const data: Record<string, unknown> = {};
    if (parsed.name !== undefined) data.name = parsed.name;
    if (parsed.category !== undefined) data.category = parsed.category;
    if (parsed.unit !== undefined) data.unit = parsed.unit;
    if (parsed.costPrice !== undefined) data.costPrice = parsed.costPrice;
    if (parsed.sellPrice !== undefined) data.sellPrice = parsed.sellPrice;
    if (parsed.taxRate !== undefined) data.taxRate = parsed.taxRate;
    if (parsed.lowStockAlert !== undefined) data.lowStockAlert = parsed.lowStockAlert;
    if (parsed.barcode !== undefined) data.barcode = parsed.barcode;
    if (parsed.imageUrl !== undefined) data.imageUrl = parsed.imageUrl;
    if (parsed.isActive !== undefined) data.isActive = parsed.isActive;
    if (parsed.metadata !== undefined) data.metadata = parsed.metadata;

    return this.prisma.product.update({ where: { id: productId }, data: data as any });
  }

  /** Soft-delete (keeps ledger history intact) with strict tenant storeId ownership enforcement. */
  async archiveProduct(productId: string, storeId: string) {
    const existing = await this.prisma.product.findUnique({ where: { id: productId } });
    if (!existing) {
      const err = new Error('Product not found');
      (err as any).statusCode = 404;
      throw err;
    }
    if (existing.storeId !== storeId) {
      const err = new Error('Cross-tenant product archive denied');
      (err as any).statusCode = 403;
      throw err;
    }
    return this.prisma.product.update({ where: { id: productId }, data: { isActive: false } });
  }

  /** Fuzzy SKU/name match so voice & OCR channels can reference products loosely. */
  async resolveProduct(storeId: string, productId?: string, sku?: string): Promise<ResolvedProduct | null> {
    if (productId) {
      return this.prisma.product.findFirst({
        where: { id: productId, storeId },
        select: LEAN_PRODUCT_SELECT,
      });
    }
    if (sku) {
      const exact = await this.prisma.product.findUnique({
        where: { storeId_sku: { storeId, sku } },
        select: LEAN_PRODUCT_SELECT,
      });
      if (exact) return exact;
      const normalized = normalizeSku(sku);
      const candidates = await this.prisma.product.findMany({
        where: { storeId, isActive: true },
        select: LEAN_PRODUCT_SELECT,
      });
      const byNormalized = candidates.find((p) => normalizeSku(p.sku) === normalized);
      if (byNormalized) return byNormalized;
      const lower = sku.toLowerCase();
      return candidates.find((p) => p.name.toLowerCase().includes(lower)) ?? null;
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
      indexProduct(row);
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
    return products.filter((p) => p.currentStock <= p.lowStockAlert);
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

        const nextCategory = item.category !== undefined ? category : existing.category;
        const nextUnit = item.unit !== undefined ? unit : existing.unit;
        const nextCostPrice = item.costPrice !== undefined ? costPrice : existing.costPrice;
        const nextSellPrice = item.sellPrice !== undefined ? sellPrice : existing.sellPrice;
        const nextTaxRate = item.taxRate !== undefined ? taxRate : existing.taxRate;
        const nextLowStockAlert = item.lowStockAlert !== undefined ? lowStockAlert : existing.lowStockAlert;
        const nextHsn = item.hsn !== undefined ? hsn : existing.hsn;
        const nextBarcode = item.barcode !== undefined ? barcode : existing.barcode;
        const nextIsService = item.isService !== undefined ? isService : existing.isService;
        const stockShouldChange =
          overwriteStock && item.openingStock !== undefined && item.openingStock !== existing.currentStock;

        const hasFieldChanges =
          existing.name !== name ||
          existing.category !== nextCategory ||
          existing.unit !== nextUnit ||
          existing.costPrice !== nextCostPrice ||
          existing.sellPrice !== nextSellPrice ||
          existing.taxRate !== nextTaxRate ||
          existing.lowStockAlert !== nextLowStockAlert ||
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
          const delta = openingStock - existing.currentStock;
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
