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

  /** Full stock snapshot for app display / reports. */
  async stockSnapshot(storeId: string) {
    return this.prisma.product.findMany({
      where: { storeId, isActive: true },
      orderBy: [{ category: 'asc' }, { name: 'asc' }],
    });
  }
}
