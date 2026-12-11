import { Prisma, PrismaClient, Customer, Product, Sale, SaleItem, StockMovement } from '@prisma/client';

export class LedgerError extends Error {
  constructor(message: string, public readonly statusCode: number = 400) {
    super(message);
    this.name = new.target.name;
  }
}

export class InsufficientStockError extends LedgerError {
  constructor(sku: string, currentStock: string, delta: string) {
    super(`Insufficient stock for ${sku}: current=${currentStock}, delta=${delta}`, 409);
  }
}

export class ProductNotFoundError extends LedgerError {
  constructor(storeId: string, identifier?: string) {
    super(`Product not found (storeId=${storeId}, id/sku=${identifier ?? 'unknown'})`, 404);
  }
}

export class InvalidStockOperationError extends LedgerError {
  constructor(message: string) {
    super(message, 400);
  }
}

export interface SaleItemInput {
  productId?: string;
  sku?: string;
  name?: string;
  quantity: number;
  unitPrice?: number;
}

export interface RecordSaleInput {
  amount: number | Prisma.Decimal;
  mode: string;
  source: string;
  confidence?: number;
  phone?: string;
  customerName?: string;
  storeId?: string;
  eventId?: string;
  externalOrderId?: string;
  metadata?: Record<string, unknown>;
  items?: SaleItemInput[];
  /**
   * When true (e.g. ONDC default catalog orders where a Store row may not exist
   * in lightweight/mock environments), missing stores or unmapped SKUs are
   * skipped rather than failing the transaction.
   */
  resolveOptionalStore?: boolean;
}

export interface RecordSaleResult {
  sale: Sale;
  customer: Customer | null;
  items: SaleItem[];
  movements: StockMovement[];
  deduplicated: boolean;
}

export type StockMovementType = 'PURCHASE_IN' | 'SALE_OUT' | 'ADJUSTMENT' | 'RETURN' | 'OPENING';

export interface StockOpInput {
  storeId: string;
  productId?: string;
  sku?: string;
  quantity: number;
  type: StockMovementType;
  source?: string;
  confidence?: number;
  eventId?: string;
  refType?: string;
  refId?: string;
  note?: string;
}

export interface AdjustStockInput {
  storeId: string;
  productId?: string;
  sku?: string;
  targetStock: number;
  source?: string;
  confidence?: number;
  eventId?: string;
  refType?: string;
  refId?: string;
  note?: string;
}

export interface StockOpResult {
  productId: string;
  delta: number;
  balance: number;
  lowStock: boolean;
  deduplicated: boolean;
}

export interface CreateProductInput {
  sku: string;
  name: string;
  unit?: string;
  category?: string;
  costPrice?: number;
  sellPrice?: number;
  taxRate?: number;
  openingStock?: number;
  lowStockAlert?: number;
  isService?: boolean;
  source?: string;
  confidence?: number;
  imageUrl?: string;
  barcode?: string;
  metadata?: Prisma.InputJsonValue;
}

export interface EditProductInput {
  name?: string;
  category?: string;
  unit?: string;
  costPrice?: number;
  sellPrice?: number;
  taxRate?: number;
  lowStockAlert?: number;
  barcode?: string;
  imageUrl?: string;
  isActive?: boolean;
  metadata?: Prisma.InputJsonValue;
}

interface LockedProductRow {
  id: string;
  storeId: string;
  sku: string;
  name: string;
  currentStock: Prisma.Decimal.Value;
  lowStockAlert: Prisma.Decimal.Value;
  sellPrice: Prisma.Decimal.Value;
  isService: boolean;
}

interface LockedCustomerRow {
  id: string;
  phone: string;
  totalSales: Prisma.Decimal.Value;
  totalOrders: number;
  preferredMode: string | null;
  lastOrderAt: Date | null;
}

export function toMoneyDecimal(value: Prisma.Decimal.Value): Prisma.Decimal {
  return new Prisma.Decimal(value).toDecimalPlaces(2);
}

export function toStockDecimal(value: Prisma.Decimal.Value): Prisma.Decimal {
  return new Prisma.Decimal(value).toDecimalPlaces(3);
}

function isUniqueConstraintError(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && (err as { code?: string }).code === 'P2002');
}

export class LedgerService {
  constructor(private readonly prisma: PrismaClient) {}

  /**
   * Atomically records a Sale, updates Customer aggregates, persists SaleItem rows,
   * and deducts inventory with row-level locks inside a single interactive transaction.
   * Safe against Bull/webhook retries via Sale.eventId and Sale.externalOrderId.
   */
  async recordSale(input: RecordSaleInput): Promise<RecordSaleResult> {
    const saleAmount = toMoneyDecimal(input.amount);
    if (!saleAmount.isFinite() || saleAmount.isNegative()) {
      throw new InvalidStockOperationError(`Invalid sale amount: ${input.amount}`);
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        // 1. Database-level idempotency check inside transaction
        const existing = await this.findExistingSale(tx, input.eventId, input.externalOrderId);
        if (existing) {
          return {
            sale: existing.sale,
            customer: existing.customer,
            items: existing.items,
            movements: [],
            deduplicated: true,
          };
        }

        // 2. Resolve storeId (optional verification for ONDC mock/default providers)
        let resolvedStoreId: string | undefined = input.storeId;
        if (input.storeId && input.resolveOptionalStore) {
          if (tx.store && typeof tx.store.findUnique === 'function') {
            const store = await tx.store.findUnique({ where: { id: input.storeId } });
            resolvedStoreId = store?.id;
          } else {
            resolvedStoreId = undefined;
          }
        }

        // 3. Ensure & lock Customer row when phone is provided
        let lockedCustomer: LockedCustomerRow | null = null;
        if (input.phone) {
          const customer = await this.ensureCustomerInTx(tx, input.phone, input.customerName, input.mode);
          lockedCustomer = await this.lockCustomerRow(tx, customer.id);
        }

        // 4. Resolve & lock all referenced Product rows in deterministic sorted order (deadlock-free)
        const resolvedLineItems: Array<{
          product: LockedProductRow;
          quantity: Prisma.Decimal;
          unitPrice: Prisma.Decimal;
          lineTotal: Prisma.Decimal;
        }> = [];

        if (input.items?.length && resolvedStoreId && tx.product) {
          const matchedProducts = new Map<string, { item: SaleItemInput; productId: string }[]>();

          for (const item of input.items) {
            if (!Number.isFinite(item.quantity) || item.quantity <= 0) {
              throw new InvalidStockOperationError(`Sale item quantity must be positive (sku=${item.sku ?? item.productId})`);
            }
            const product = await this.resolveProductInTx(tx, resolvedStoreId, item.productId, item.sku);
            if (!product) {
              if (input.resolveOptionalStore) {
                continue;
              }
              throw new ProductNotFoundError(resolvedStoreId, item.sku ?? item.productId);
            }
            const list = matchedProducts.get(product.id) ?? [];
            list.push({ item, productId: product.id });
            matchedProducts.set(product.id, list);
          }

          // Lock products in ascending ID order to prevent deadlocks across concurrent sales
          const sortedProductIds = Array.from(matchedProducts.keys()).sort();
          const lockedProducts = new Map<string, LockedProductRow>();
          for (const pid of sortedProductIds) {
            const locked = await this.lockProductRow(tx, pid);
            if (!locked) {
              throw new ProductNotFoundError(resolvedStoreId, pid);
            }
            lockedProducts.set(pid, locked);
          }

          // Validate total deduction per product before writing
          for (const pid of sortedProductIds) {
            const locked = lockedProducts.get(pid)!;
            const entries = matchedProducts.get(pid)!;
            let totalQty = new Prisma.Decimal(0);

            for (const { item } of entries) {
              const qty = toStockDecimal(item.quantity);
              const unitPrice = item.unitPrice !== undefined
                ? toMoneyDecimal(item.unitPrice)
                : toMoneyDecimal(locked.sellPrice);
              const lineTotal = unitPrice.mul(qty).toDecimalPlaces(2);
              totalQty = totalQty.plus(qty).toDecimalPlaces(3);
              resolvedLineItems.push({ product: locked, quantity: qty, unitPrice, lineTotal });
            }

            if (!locked.isService) {
              const currentStock = toStockDecimal(locked.currentStock);
              const projected = currentStock.minus(totalQty).toDecimalPlaces(3);
              if (projected.isNegative()) {
                throw new InsufficientStockError(locked.sku, currentStock.toString(), totalQty.negated().toString());
              }
            }
          }
        }

        // 5. Create Sale record
        const sale = await tx.sale.create({
          data: {
            storeId: resolvedStoreId ?? null,
            customerId: lockedCustomer?.id ?? null,
            amount: saleAmount,
            mode: input.mode,
            source: input.source,
            confidence: input.confidence ?? null,
            eventId: input.eventId ?? null,
            externalOrderId: input.externalOrderId ?? null,
            metadata: (input.metadata as Prisma.InputJsonValue | undefined) ?? undefined,
          },
        });

        // 6. Create SaleItem rows and deduct stock atomically (aggregated per productId for StockMovement)
        const createdItems: SaleItem[] = [];
        const createdMovements: StockMovement[] = [];

        if (resolvedLineItems.length > 0 && resolvedStoreId) {
          const aggregateByProduct = new Map<string, { product: LockedProductRow; totalQty: Prisma.Decimal }>();

          for (const line of resolvedLineItems) {
            const saleItem = await tx.saleItem.create({
              data: {
                saleId: sale.id,
                productId: line.product.id,
                quantity: line.quantity,
                unitPrice: line.unitPrice,
                lineTotal: line.lineTotal,
              },
            });
            createdItems.push(saleItem);

            const agg = aggregateByProduct.get(line.product.id);
            if (agg) {
              agg.totalQty = agg.totalQty.plus(line.quantity).toDecimalPlaces(3);
            } else {
              aggregateByProduct.set(line.product.id, { product: line.product, totalQty: line.quantity });
            }
          }

          const movementEventId = input.eventId ?? input.externalOrderId ?? null;
          for (const { product, totalQty } of aggregateByProduct.values()) {
            const delta = totalQty.negated().toDecimalPlaces(3);
            const newBalance = toStockDecimal(product.currentStock).plus(delta).toDecimalPlaces(3);

            await tx.product.update({
              where: { id: product.id },
              data: { currentStock: newBalance },
            });

            const movement = await tx.stockMovement.create({
              data: {
                storeId: resolvedStoreId,
                productId: product.id,
                type: 'SALE_OUT',
                quantity: delta,
                balance: newBalance,
                refType: 'SALE',
                refId: sale.id,
                eventId: movementEventId,
                source: input.source,
                confidence: input.confidence ?? null,
                note: `Sale ${sale.id}`,
              },
            });
            createdMovements.push(movement);
          }
        }

        // 7. Update Customer totals in a single Decimal write
        let updatedCustomer: Customer | null = null;
        if (lockedCustomer) {
          const newTotalSales = toMoneyDecimal(lockedCustomer.totalSales).plus(saleAmount).toDecimalPlaces(2);
          const newTotalOrders = lockedCustomer.totalOrders + 1;
          const newAverageOrderValue = newTotalSales.div(newTotalOrders).toDecimalPlaces(2);

          updatedCustomer = await tx.customer.update({
            where: { id: lockedCustomer.id },
            data: {
              totalSales: newTotalSales,
              totalOrders: newTotalOrders,
              averageOrderValue: newAverageOrderValue,
              lastOrderAt: new Date(),
              preferredMode: input.mode !== 'UNKNOWN' ? input.mode : lockedCustomer.preferredMode,
            },
          });
        }

        return {
          sale,
          customer: updatedCustomer,
          items: createdItems,
          movements: createdMovements,
          deduplicated: false,
        };
      });
    } catch (err) {
      // Handle concurrent unique constraint race on Sale.eventId / Sale.externalOrderId
      if (isUniqueConstraintError(err) && (input.eventId || input.externalOrderId)) {
        const existing = await this.findExistingSale(this.prisma, input.eventId, input.externalOrderId);
        if (existing) {
          return {
            sale: existing.sale,
            customer: existing.customer,
            items: existing.items,
            movements: [],
            deduplicated: true,
          };
        }
      }
      throw err;
    }
  }

  /**
   * Atomically applies a signed stock operation (PURCHASE_IN, SALE_OUT, ADJUSTMENT, RETURN, OPENING)
   * with row-level locking, non-negative stock guard, and idempotency on (eventId, productId, type).
   */
  async applyStockOp(input: StockOpInput): Promise<StockOpResult> {
    if (!Number.isFinite(input.quantity) || input.quantity === 0) {
      throw new InvalidStockOperationError('quantity must be non-zero');
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        const resolved = await this.resolveProductInTx(tx, input.storeId, input.productId, input.sku);
        if (!resolved) {
          throw new ProductNotFoundError(input.storeId, input.sku ?? input.productId);
        }

        const locked = await this.lockProductRow(tx, resolved.id);
        if (!locked) {
          throw new ProductNotFoundError(input.storeId, resolved.id);
        }

        // Idempotency check on (eventId, productId, type)
        if (input.eventId && tx.stockMovement && typeof tx.stockMovement.findUnique === 'function') {
          const existing = await tx.stockMovement.findUnique({
            where: {
              eventId_productId_type: {
                eventId: input.eventId,
                productId: locked.id,
                type: input.type,
              },
            },
          });
          if (existing) {
            const current = toStockDecimal(locked.currentStock);
            const alert = toStockDecimal(locked.lowStockAlert);
            return {
              productId: locked.id,
              delta: 0,
              balance: Number(current),
              lowStock: !locked.isService && current.lte(alert),
              deduplicated: true,
            };
          }
        }

        const rawDelta = input.type === 'SALE_OUT'
          ? toStockDecimal(input.quantity).abs().negated()
          : toStockDecimal(input.quantity);
        const delta = rawDelta.toDecimalPlaces(3);
        const current = toStockDecimal(locked.currentStock);
        const newBalance = current.plus(delta).toDecimalPlaces(3);

        if (!locked.isService && newBalance.isNegative()) {
          throw new InsufficientStockError(locked.sku, current.toString(), delta.toString());
        }

        await tx.product.update({
          where: { id: locked.id },
          data: { currentStock: newBalance },
        });

        await tx.stockMovement.create({
          data: {
            storeId: input.storeId,
            productId: locked.id,
            type: input.type,
            quantity: delta,
            balance: newBalance,
            source: input.source ?? 'SYSTEM',
            confidence: input.confidence ?? null,
            eventId: input.eventId ?? null,
            refType: input.refType ?? null,
            refId: input.refId ?? null,
            note: input.note ?? null,
          },
        });

        const alert = toStockDecimal(locked.lowStockAlert);
        return {
          productId: locked.id,
          delta: Number(delta),
          balance: Number(newBalance),
          lowStock: !locked.isService && newBalance.lte(alert),
          deduplicated: false,
        };
      });
    } catch (err) {
      if (isUniqueConstraintError(err) && input.eventId) {
        const product = await this.resolveProductInTx(this.prisma, input.storeId, input.productId, input.sku);
        if (product) {
          const current = toStockDecimal(product.currentStock);
          const alert = toStockDecimal(product.lowStockAlert);
          return {
            productId: product.id,
            delta: 0,
            balance: Number(current),
            lowStock: !product.isService && current.lte(alert),
            deduplicated: true,
          };
        }
      }
      throw err;
    }
  }

  /**
   * Atomically sets a product's stock to targetStock by locking the row,
   * computing delta = targetStock - currentStock inside the transaction,
   * guarding against negative stock, and recording an ADJUSTMENT movement.
   */
  async adjustStock(input: AdjustStockInput): Promise<StockOpResult> {
    if (!Number.isFinite(input.targetStock)) {
      throw new InvalidStockOperationError('targetStock must be a finite number');
    }

    const target = toStockDecimal(input.targetStock);

    try {
      return await this.prisma.$transaction(async (tx) => {
        const resolved = await this.resolveProductInTx(tx, input.storeId, input.productId, input.sku);
        if (!resolved) {
          throw new ProductNotFoundError(input.storeId, input.sku ?? input.productId);
        }

        const locked = await this.lockProductRow(tx, resolved.id);
        if (!locked) {
          throw new ProductNotFoundError(input.storeId, resolved.id);
        }

        if (input.eventId && tx.stockMovement && typeof tx.stockMovement.findUnique === 'function') {
          const existing = await tx.stockMovement.findUnique({
            where: {
              eventId_productId_type: {
                eventId: input.eventId,
                productId: locked.id,
                type: 'ADJUSTMENT',
              },
            },
          });
          if (existing) {
            const current = toStockDecimal(locked.currentStock);
            const alert = toStockDecimal(locked.lowStockAlert);
            return {
              productId: locked.id,
              delta: 0,
              balance: Number(current),
              lowStock: !locked.isService && current.lte(alert),
              deduplicated: true,
            };
          }
        }

        if (!locked.isService && target.isNegative()) {
          throw new InsufficientStockError(locked.sku, toStockDecimal(locked.currentStock).toString(), target.toString());
        }

        const current = toStockDecimal(locked.currentStock);
        const delta = target.minus(current).toDecimalPlaces(3);
        const alert = toStockDecimal(locked.lowStockAlert);

        if (delta.isZero()) {
          return {
            productId: locked.id,
            delta: 0,
            balance: Number(current),
            lowStock: !locked.isService && current.lte(alert),
            deduplicated: false,
          };
        }

        await tx.product.update({
          where: { id: locked.id },
          data: { currentStock: target },
        });

        await tx.stockMovement.create({
          data: {
            storeId: input.storeId,
            productId: locked.id,
            type: 'ADJUSTMENT',
            quantity: delta,
            balance: target,
            source: input.source ?? 'SYSTEM',
            confidence: input.confidence ?? null,
            eventId: input.eventId ?? null,
            refType: input.refType ?? null,
            refId: input.refId ?? null,
            note: input.note ?? null,
          },
        });

        return {
          productId: locked.id,
          delta: Number(delta),
          balance: Number(target),
          lowStock: !locked.isService && target.lte(alert),
          deduplicated: false,
        };
      });
    } catch (err) {
      if (isUniqueConstraintError(err) && input.eventId) {
        const product = await this.resolveProductInTx(this.prisma, input.storeId, input.productId, input.sku);
        if (product) {
          const current = toStockDecimal(product.currentStock);
          const alert = toStockDecimal(product.lowStockAlert);
          return {
            productId: product.id,
            delta: 0,
            balance: Number(current),
            lowStock: !product.isService && current.lte(alert),
            deduplicated: true,
          };
        }
      }
      throw err;
    }
  }

  /** Transactional product creation/upsert with optional opening stock movement. */
  async createProduct(storeId: string, data: CreateProductInput): Promise<Product> {
    const openingStock = toStockDecimal(data.openingStock ?? 0);
    if (!data.isService && openingStock.isNegative()) {
      throw new InvalidStockOperationError('openingStock cannot be negative');
    }

    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.product.findUnique({
        where: { storeId_sku: { storeId, sku: data.sku } },
      });

      if (existing) {
        return tx.product.update({
          where: { id: existing.id },
          data: {
            name: data.name,
            unit: data.unit ?? existing.unit,
            category: data.category ?? existing.category,
            costPrice: data.costPrice !== undefined ? toMoneyDecimal(data.costPrice) : existing.costPrice,
            sellPrice: data.sellPrice !== undefined ? toMoneyDecimal(data.sellPrice) : existing.sellPrice,
            taxRate: data.taxRate !== undefined ? toMoneyDecimal(data.taxRate) : existing.taxRate,
            lowStockAlert: data.lowStockAlert !== undefined ? toStockDecimal(data.lowStockAlert) : existing.lowStockAlert,
            isService: data.isService ?? existing.isService,
            source: data.source ?? existing.source,
            confidence: data.confidence ?? existing.confidence,
            imageUrl: data.imageUrl ?? existing.imageUrl,
            barcode: data.barcode ?? existing.barcode,
          },
        });
      }

      const product = await tx.product.create({
        data: {
          storeId,
          sku: data.sku,
          name: data.name,
          unit: data.unit ?? 'pcs',
          category: data.category,
          costPrice: toMoneyDecimal(data.costPrice ?? 0),
          sellPrice: toMoneyDecimal(data.sellPrice ?? 0),
          taxRate: toMoneyDecimal(data.taxRate ?? 0),
          openingStock,
          currentStock: openingStock,
          lowStockAlert: toStockDecimal(data.lowStockAlert ?? 5),
          isService: data.isService ?? false,
          source: data.source ?? 'MANUAL',
          confidence: data.confidence,
          imageUrl: data.imageUrl,
          barcode: data.barcode,
          metadata: data.metadata,
        },
      });

      if (openingStock.gt(0)) {
        await tx.stockMovement.create({
          data: {
            storeId,
            productId: product.id,
            type: 'OPENING',
            quantity: openingStock,
            balance: openingStock,
            source: data.source ?? 'MANUAL',
            note: 'Opening stock',
          },
        });
      }

      return product;
    });
  }

  /** Transactional product field edit. */
  async editProduct(productId: string, patch: EditProductInput): Promise<Product> {
    return this.prisma.$transaction(async (tx) => {
      const data: Prisma.ProductUpdateInput = {};
      if (patch.name !== undefined) data.name = patch.name;
      if (patch.category !== undefined) data.category = patch.category;
      if (patch.unit !== undefined) data.unit = patch.unit;
      if (patch.costPrice !== undefined) data.costPrice = toMoneyDecimal(patch.costPrice);
      if (patch.sellPrice !== undefined) data.sellPrice = toMoneyDecimal(patch.sellPrice);
      if (patch.taxRate !== undefined) data.taxRate = toMoneyDecimal(patch.taxRate);
      if (patch.lowStockAlert !== undefined) data.lowStockAlert = toStockDecimal(patch.lowStockAlert);
      if (patch.barcode !== undefined) data.barcode = patch.barcode;
      if (patch.imageUrl !== undefined) data.imageUrl = patch.imageUrl;
      if (patch.isActive !== undefined) data.isActive = patch.isActive;
      if (patch.metadata !== undefined) data.metadata = patch.metadata;

      return tx.product.update({ where: { id: productId }, data });
    });
  }

  /** Transactional soft-archive of a product. */
  async archiveProduct(productId: string): Promise<Product> {
    return this.prisma.$transaction(async (tx) => {
      return tx.product.update({ where: { id: productId }, data: { isActive: false } });
    });
  }

  /** Transactional idempotent seeding of template SKUs + opening stock movements. */
  async seedProductsFromTemplate(
    storeId: string,
    templateKey: string,
    templateName: string,
    skus: Array<{
      sku: string;
      name: string;
      category?: string;
      unit: string;
      costPrice: number;
      sellPrice: number;
      taxRate: number;
      openingStock: number;
      lowStockAlert: number;
      isService?: boolean;
    }>,
  ): Promise<{ created: number; skipped: number }> {
    return this.prisma.$transaction(async (tx) => {
      let created = 0;
      let skipped = 0;

      for (const sku of skus) {
        const existing = await tx.product.findUnique({
          where: { storeId_sku: { storeId, sku: sku.sku } },
        });
        if (existing) {
          skipped++;
          continue;
        }

        const openingStock = toStockDecimal(sku.openingStock);
        const product = await tx.product.create({
          data: {
            storeId,
            sku: sku.sku,
            name: sku.name,
            category: sku.category,
            unit: sku.unit,
            costPrice: toMoneyDecimal(sku.costPrice),
            sellPrice: toMoneyDecimal(sku.sellPrice),
            taxRate: toMoneyDecimal(sku.taxRate),
            openingStock,
            currentStock: openingStock,
            lowStockAlert: toStockDecimal(sku.lowStockAlert),
            isService: sku.isService ?? false,
            source: 'TEMPLATE',
            metadata: { templateKey, editable: true },
          },
        });

        if (openingStock.gt(0)) {
          await tx.stockMovement.create({
            data: {
              storeId,
              productId: product.id,
              type: 'OPENING',
              quantity: openingStock,
              balance: openingStock,
              source: 'SYSTEM',
              note: `Opening stock from template "${templateName}"`,
            },
          });
        }
        created++;
      }

      return { created, skipped };
    });
  }

  // ─── Internal Helpers ──────────────────────────────────────────────────────

  private async findExistingSale(
    client: Prisma.TransactionClient | PrismaClient,
    eventId?: string,
    externalOrderId?: string,
  ): Promise<{ sale: Sale; customer: Customer | null; items: SaleItem[] } | null> {
    if (!client.sale || typeof client.sale.findUnique !== 'function') {
      return null;
    }

    if (eventId) {
      const found = await client.sale.findUnique({
        where: { eventId },
        include: { customer: true, items: true },
      });
      if (found) {
        return { sale: found, customer: found.customer ?? null, items: found.items ?? [] };
      }
    }

    if (externalOrderId) {
      const found = await client.sale.findUnique({
        where: { externalOrderId },
        include: { customer: true, items: true },
      });
      if (found) {
        return { sale: found, customer: found.customer ?? null, items: found.items ?? [] };
      }
    }

    return null;
  }

  private async ensureCustomerInTx(
    tx: Prisma.TransactionClient,
    phone: string,
    name?: string,
    mode?: string,
  ): Promise<Customer> {
    if (typeof tx.customer.upsert === 'function') {
      return tx.customer.upsert({
        where: { phone },
        create: {
          phone,
          name: name ?? null,
          totalSales: toMoneyDecimal(0),
          totalOrders: 0,
          averageOrderValue: toMoneyDecimal(0),
          preferredMode: mode && mode !== 'UNKNOWN' ? mode : null,
        },
        update: {},
      });
    }

    const existing = await tx.customer.findUnique({ where: { phone } });
    if (existing) return existing;

    return tx.customer.create({
      data: {
        phone,
        name: name ?? null,
        totalSales: toMoneyDecimal(0),
        totalOrders: 0,
        averageOrderValue: toMoneyDecimal(0),
        preferredMode: mode && mode !== 'UNKNOWN' ? mode : null,
      },
    });
  }

  private async lockCustomerRow(
    tx: Prisma.TransactionClient,
    customerId: string,
  ): Promise<LockedCustomerRow | null> {
    if (typeof (tx as unknown as { $queryRaw?: unknown }).$queryRaw === 'function') {
      const rows = await tx.$queryRaw<LockedCustomerRow[]>`
        SELECT "id", "phone", "totalSales", "totalOrders", "preferredMode", "lastOrderAt"
        FROM "Customer"
        WHERE "id" = ${customerId}
        FOR UPDATE
      `;
      return rows[0] ?? null;
    }

    const customer = await tx.customer.findUnique({ where: { id: customerId } });
    if (!customer) return null;
    return {
      id: customer.id,
      phone: customer.phone,
      totalSales: customer.totalSales ?? 0,
      totalOrders: customer.totalOrders ?? 0,
      preferredMode: customer.preferredMode ?? null,
      lastOrderAt: customer.lastOrderAt ?? null,
    };
  }

  private async lockProductRow(
    tx: Prisma.TransactionClient,
    productId: string,
  ): Promise<LockedProductRow | null> {
    if (typeof (tx as unknown as { $queryRaw?: unknown }).$queryRaw === 'function') {
      const rows = await tx.$queryRaw<LockedProductRow[]>`
        SELECT "id", "storeId", "sku", "name", "currentStock", "lowStockAlert", "sellPrice", "isService"
        FROM "Product"
        WHERE "id" = ${productId}
        FOR UPDATE
      `;
      return rows[0] ?? null;
    }

    const product = await tx.product.findUnique({ where: { id: productId } });
    if (!product) return null;
    return {
      id: product.id,
      storeId: product.storeId,
      sku: product.sku,
      name: product.name,
      currentStock: product.currentStock,
      lowStockAlert: product.lowStockAlert,
      sellPrice: product.sellPrice,
      isService: product.isService,
    };
  }

  private async resolveProductInTx(
    tx: Prisma.TransactionClient | PrismaClient,
    storeId: string,
    productId?: string,
    sku?: string,
  ): Promise<Product | null> {
    if (productId) {
      return tx.product.findFirst({ where: { id: productId, storeId } });
    }
    if (sku) {
      const exact = await tx.product.findUnique({ where: { storeId_sku: { storeId, sku } } });
      if (exact) return exact;

      const normalized = sku.toLowerCase().replace(/[^a-z0-9]/g, '');
      const candidates = await tx.product.findMany({ where: { storeId, isActive: true } });
      return (
        candidates.find(
          (p) =>
            p.sku.toLowerCase().replace(/[^a-z0-9]/g, '') === normalized ||
            p.name.toLowerCase().includes(sku.toLowerCase()),
        ) ?? null
      );
    }
    return null;
  }
}
