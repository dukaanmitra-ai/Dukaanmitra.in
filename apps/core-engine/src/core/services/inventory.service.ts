/**
 * InventoryService — deterministic stock engine.
 *
 * All agents (voice, OCR, photo, chat, app) go through this single service.
 * Business state never depends on an LLM's arithmetic: agents extract intent,
 * this service applies it deterministically and emits events.
 */

import { PrismaClient } from '@prisma/client';
import { getTemplate } from '../templates/business-templates';
import {
  LedgerService,
  StockOpInput,
  AdjustStockInput,
  StockOpResult,
  EditProductInput,
  CreateProductInput,
} from './ledger.service';

export type { StockOpInput, AdjustStockInput, StockOpResult };
export type ProductEditInput = EditProductInput;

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

  /** Edit any product field — used by app UI and by AI "edit" intents. */
  async editProduct(productId: string, patch: ProductEditInput) {
    return this.ledger.editProduct(productId, patch);
  }

  /** Soft-delete (keeps ledger history intact). */
  async archiveProduct(productId: string) {
    return this.ledger.archiveProduct(productId);
  }

  /** Fuzzy SKU/name match so voice & OCR channels can reference products loosely. */
  async resolveProduct(storeId: string, productId?: string, sku?: string) {
    if (productId) {
      return this.prisma.product.findFirst({ where: { id: productId, storeId } });
    }
    if (sku) {
      const exact = await this.prisma.product.findUnique({ where: { storeId_sku: { storeId, sku } } });
      if (exact) return exact;
      const normalized = sku.toLowerCase().replace(/[^a-z0-9]/g, '');
      const candidates = await this.prisma.product.findMany({ where: { storeId, isActive: true } });
      return candidates.find(
        (p) => p.sku.toLowerCase().replace(/[^a-z0-9]/g, '') === normalized ||
               p.name.toLowerCase().includes(sku.toLowerCase())
      ) ?? null;
    }
    return null;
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
