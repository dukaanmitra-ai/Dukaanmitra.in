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

export type SaleLedgerIntent = 'INSTANT_SALE' | 'UDHAAR_ENTRY' | 'JAMA_ENTRY';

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
  intent?: SaleLedgerIntent;
  originalMessageId?: string;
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
  creditBalance?: number;
}

export interface HoldPendingProposalInput {
  phone: string;
  customerName?: string;
  amount: number;
  mode: string;
  intent: SaleLedgerIntent;
  confidence?: number;
  source: string;
  originalMessageId?: string;
  parentEventId?: string;
}

export interface HoldPendingProposalResult {
  customer: Customer;
  proposalId: string;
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

export type StockMovementType = 'PURCHASE_IN' | 'SALE_OUT' | 'ADJUSTMENT' | 'RETURN' | 'OPENING';

export interface StockOpInput {
  storeId: string;
  productId?: string;
  sku?: string;
  resolvedProduct?: ResolvedProduct;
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
  resolvedProduct?: ResolvedProduct;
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
  sku: string;
  name: string;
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
  name: string | null;
  totalSales: Prisma.Decimal.Value;
  totalOrders: number;
  preferredMode: string | null;
  lastOrderAt: Date | null;
  metadata: Prisma.JsonValue | null;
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
      return await this.runInTx(async (tx) => {
        const hasRawLock = typeof (tx as unknown as { $queryRaw?: unknown }).$queryRaw === 'function';
        const persistMoney = (v: Prisma.Decimal) => (hasRawLock ? v : v.toNumber());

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
          const customer = await this.ensureCustomerInTx(tx, input.phone, input.customerName, input.mode, hasRawLock);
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

        // 5. Compute khata ledger metadata & customer updates for UDHAAR_ENTRY / JAMA_ENTRY / INSTANT_SALE
        const resolvedIntent: SaleLedgerIntent = input.intent ?? 'INSTANT_SALE';
        const existingMetadata: Record<string, unknown> =
          lockedCustomer?.metadata && typeof lockedCustomer.metadata === 'object' && !Array.isArray(lockedCustomer.metadata)
            ? { ...(lockedCustomer.metadata as Record<string, unknown>) }
            : {};

        let saleMetadata: Record<string, unknown> | undefined = input.metadata ? { ...input.metadata } : undefined;
        let nextCreditBalanceNum: number | undefined;

        if (resolvedIntent === 'UDHAAR_ENTRY') {
          const previousCreditBalance = toMoneyDecimal((existingMetadata.creditBalance as Prisma.Decimal.Value | undefined) ?? 0);
          const nextCreditBalance = previousCreditBalance.plus(saleAmount).toDecimalPlaces(2);
          nextCreditBalanceNum = nextCreditBalance.toNumber();
          saleMetadata = {
            ...(saleMetadata ?? {}),
            ledgerType: 'UDHAAR_ENTRY',
            intent: 'UDHAAR_ENTRY',
            customerName: input.customerName || lockedCustomer?.name || undefined,
            previousCreditBalance: previousCreditBalance.toNumber(),
            creditBalance: nextCreditBalanceNum,
            originalMessageId: input.originalMessageId,
          };
        } else if (resolvedIntent === 'JAMA_ENTRY') {
          const previousCreditBalance = toMoneyDecimal((existingMetadata.creditBalance as Prisma.Decimal.Value | undefined) ?? 0);
          const rawNext = previousCreditBalance.minus(saleAmount).toDecimalPlaces(2);
          const nextCreditBalance = rawNext.isNegative() ? toMoneyDecimal(0) : rawNext;
          const rawOverpayment = saleAmount.minus(previousCreditBalance).toDecimalPlaces(2);
          const overpayment = rawOverpayment.isNegative() ? toMoneyDecimal(0) : rawOverpayment;
          nextCreditBalanceNum = nextCreditBalance.toNumber();
          saleMetadata = {
            ...(saleMetadata ?? {}),
            ledgerType: 'JAMA_ENTRY',
            intent: 'JAMA_ENTRY',
            customerName: input.customerName || lockedCustomer?.name || undefined,
            settlementAmount: saleAmount.toNumber(),
            previousCreditBalance: previousCreditBalance.toNumber(),
            creditBalance: nextCreditBalanceNum,
            overpayment: overpayment.toNumber(),
            originalMessageId: input.originalMessageId,
          };
        }

        // Create Sale record
        const sale = await tx.sale.create({
          data: {
            storeId: resolvedStoreId ?? null,
            customerId: lockedCustomer?.id ?? null,
            amount: persistMoney(saleAmount) as Prisma.Decimal,
            mode: input.mode,
            source: input.source,
            confidence: input.confidence ?? null,
            eventId: input.eventId ?? null,
            externalOrderId: input.externalOrderId ?? null,
            metadata: (saleMetadata as Prisma.InputJsonValue | undefined) ?? undefined,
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

        // 7. Update Customer totals or khata creditBalance in a single Decimal write
        let updatedCustomer: Customer | null = null;
        if (lockedCustomer) {
          if (resolvedIntent === 'UDHAAR_ENTRY' || resolvedIntent === 'JAMA_ENTRY') {
            updatedCustomer = await tx.customer.update({
              where: { id: lockedCustomer.id },
              data: {
                ...(input.customerName && !lockedCustomer.name ? { name: input.customerName } : {}),
                lastOrderAt: new Date(),
                metadata: {
                  ...existingMetadata,
                  creditBalance: nextCreditBalanceNum ?? 0,
                } as Prisma.InputJsonValue,
              },
            });
          } else {
            const newTotalSales = toMoneyDecimal(lockedCustomer.totalSales).plus(saleAmount).toDecimalPlaces(2);
            const newTotalOrders = lockedCustomer.totalOrders + 1;
            const newAverageOrderValue = newTotalSales.div(newTotalOrders).toDecimalPlaces(2);

            updatedCustomer = await tx.customer.update({
              where: { id: lockedCustomer.id },
              data: {
                ...(input.customerName && !lockedCustomer.name ? { name: input.customerName } : {}),
                totalSales: persistMoney(newTotalSales) as Prisma.Decimal,
                totalOrders: newTotalOrders,
                averageOrderValue: persistMoney(newAverageOrderValue) as Prisma.Decimal,
                lastOrderAt: new Date(),
                preferredMode: input.mode !== 'UNKNOWN' ? input.mode : lockedCustomer.preferredMode,
              },
            });
          }
        }

        return {
          sale,
          customer: updatedCustomer,
          items: createdItems,
          movements: createdMovements,
          deduplicated: false,
          ...(nextCreditBalanceNum !== undefined ? { creditBalance: nextCreditBalanceNum } : {}),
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
   * Atomically holds an unconfirmed high-value khata entry as a pending maker-checker
   * proposal inside Customer.metadata without creating a Sale row.
   */
  async holdPendingProposal(input: HoldPendingProposalInput): Promise<HoldPendingProposalResult> {
    return this.runInTx(async (tx) => {
      const hasRawLock = typeof (tx as unknown as { $queryRaw?: unknown }).$queryRaw === 'function';
      const customer = await this.ensureCustomerInTx(tx, input.phone, input.customerName, input.mode, hasRawLock);
      const locked = await this.lockCustomerRow(tx, customer.id);
      const existingMetadata: Record<string, unknown> =
        locked?.metadata && typeof locked.metadata === 'object' && !Array.isArray(locked.metadata)
          ? { ...(locked.metadata as Record<string, unknown>) }
          : {};

      const proposalId = `prop_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const pendingProposals: Record<string, unknown> =
        existingMetadata.pendingProposals && typeof existingMetadata.pendingProposals === 'object'
          ? { ...(existingMetadata.pendingProposals as Record<string, unknown>) }
          : {};

      pendingProposals[proposalId] = {
        proposalId,
        amount: input.amount,
        mode: input.mode,
        intent: input.intent,
        customerName: input.customerName || locked?.name || undefined,
        confidence: input.confidence,
        source: input.source,
        originalMessageId: input.originalMessageId,
        parentEventId: input.parentEventId,
        createdAt: new Date().toISOString(),
      };

      const updatedCustomer = await tx.customer.update({
        where: { id: customer.id },
        data: {
          metadata: {
            ...existingMetadata,
            pendingProposals,
            latestProposalId: proposalId,
          } as Prisma.InputJsonValue,
        },
      });

      return { customer: updatedCustomer, proposalId };
    });
  }

  private async runInTx<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    if (typeof (this.prisma as unknown as { $transaction?: unknown }).$transaction === 'function') {
      return this.prisma.$transaction(fn);
    }
    return fn(this.prisma as unknown as Prisma.TransactionClient);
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
      return await this.runInTx(async (tx) => {
        const hasRawLock = typeof (tx as unknown as { $queryRaw?: unknown }).$queryRaw === 'function';
        const resolved = input.resolvedProduct ?? await this.resolveProductInTx(tx, input.storeId, input.productId, input.sku);
        if (!resolved) {
          throw new ProductNotFoundError(input.storeId, input.sku ?? input.productId);
        }

        const locked: LockedProductRow | null = hasRawLock
          ? await this.lockProductRow(tx, resolved.id)
          : {
              id: resolved.id,
              storeId: input.storeId,
              sku: resolved.sku,
              name: resolved.name,
              currentStock: resolved.currentStock,
              lowStockAlert: resolved.lowStockAlert,
              sellPrice: 0,
              isService: resolved.isService,
            };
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
              sku: locked.sku,
              name: locked.name,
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

        const dbDelta = hasRawLock ? delta : delta.toNumber();
        const dbBalance = hasRawLock ? newBalance : newBalance.toNumber();

        await tx.product.update({
          where: { id: locked.id },
          data: { currentStock: dbBalance },
        });

        await tx.stockMovement.create({
          data: {
            storeId: input.storeId,
            productId: locked.id,
            type: input.type,
            quantity: dbDelta,
            balance: dbBalance,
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
          sku: locked.sku,
          name: locked.name,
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
            sku: product.sku,
            name: product.name,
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
      return await this.runInTx(async (tx) => {
        const hasRawLock = typeof (tx as unknown as { $queryRaw?: unknown }).$queryRaw === 'function';
        const resolved = input.resolvedProduct ?? await this.resolveProductInTx(tx, input.storeId, input.productId, input.sku);
        if (!resolved) {
          throw new ProductNotFoundError(input.storeId, input.sku ?? input.productId);
        }

        const locked: LockedProductRow | null = hasRawLock
          ? await this.lockProductRow(tx, resolved.id)
          : {
              id: resolved.id,
              storeId: input.storeId,
              sku: resolved.sku,
              name: resolved.name,
              currentStock: resolved.currentStock,
              lowStockAlert: resolved.lowStockAlert,
              sellPrice: 0,
              isService: resolved.isService,
            };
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
              sku: locked.sku,
              name: locked.name,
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
            sku: locked.sku,
            name: locked.name,
            delta: 0,
            balance: Number(current),
            lowStock: !locked.isService && current.lte(alert),
            deduplicated: false,
          };
        }

        const dbDelta = hasRawLock ? delta : delta.toNumber();
        const dbTarget = hasRawLock ? target : target.toNumber();

        await tx.product.update({
          where: { id: locked.id },
          data: { currentStock: dbTarget },
        });

        await tx.stockMovement.create({
          data: {
            storeId: input.storeId,
            productId: locked.id,
            type: 'ADJUSTMENT',
            quantity: dbDelta,
            balance: dbTarget,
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
          sku: locked.sku,
          name: locked.name,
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
            sku: product.sku,
            name: product.name,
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

    return this.runInTx(async (tx) => {
      const hasRawLock = typeof (tx as unknown as { $queryRaw?: unknown }).$queryRaw === 'function';
      const toMoney = (v: number) => (hasRawLock ? toMoneyDecimal(v) : toMoneyDecimal(v).toNumber());
      const toStock = (v: Prisma.Decimal) => (hasRawLock ? v : v.toNumber());

      const product = await tx.product.upsert({
        where: { storeId_sku: { storeId, sku: data.sku } },
        create: {
          storeId,
          sku: data.sku,
          name: data.name,
          unit: data.unit ?? 'pcs',
          category: data.category,
          costPrice: toMoney(data.costPrice ?? 0),
          sellPrice: toMoney(data.sellPrice ?? 0),
          taxRate: toMoney(data.taxRate ?? 0),
          openingStock: toStock(openingStock),
          currentStock: toStock(openingStock),
          lowStockAlert: toStock(toStockDecimal(data.lowStockAlert ?? 5)),
          isService: data.isService ?? false,
          source: data.source ?? 'MANUAL',
          confidence: data.confidence,
          imageUrl: data.imageUrl,
          barcode: data.barcode,
          metadata: data.metadata,
        },
        update: {
          name: data.name,
          ...(data.unit !== undefined ? { unit: data.unit } : {}),
          ...(data.category !== undefined ? { category: data.category } : {}),
          ...(data.costPrice !== undefined ? { costPrice: toMoney(data.costPrice) } : {}),
          ...(data.sellPrice !== undefined ? { sellPrice: toMoney(data.sellPrice) } : {}),
          ...(data.taxRate !== undefined ? { taxRate: toMoney(data.taxRate) } : {}),
          ...(data.lowStockAlert !== undefined ? { lowStockAlert: toStock(toStockDecimal(data.lowStockAlert)) } : {}),
          ...(data.isService !== undefined ? { isService: data.isService } : {}),
          ...(data.source !== undefined ? { source: data.source } : {}),
          ...(data.confidence !== undefined ? { confidence: data.confidence } : {}),
          ...(data.imageUrl !== undefined ? { imageUrl: data.imageUrl } : {}),
          ...(data.barcode !== undefined ? { barcode: data.barcode } : {}),
        },
      });

      if (openingStock.gt(0) && Number(product.currentStock) === openingStock.toNumber()) {
        await tx.stockMovement.create({
          data: {
            storeId,
            productId: product.id,
            type: 'OPENING',
            quantity: toStock(openingStock),
            balance: toStock(openingStock),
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
    return this.runInTx(async (tx) => {
      const hasRawLock = typeof (tx as unknown as { $queryRaw?: unknown }).$queryRaw === 'function';
      const toMoney = (v: number) => (hasRawLock ? toMoneyDecimal(v) : toMoneyDecimal(v).toNumber());
      const toStock = (v: number) => (hasRawLock ? toStockDecimal(v) : toStockDecimal(v).toNumber());

      const data: Prisma.ProductUpdateInput = {};
      if (patch.name !== undefined) data.name = patch.name;
      if (patch.category !== undefined) data.category = patch.category;
      if (patch.unit !== undefined) data.unit = patch.unit;
      if (patch.costPrice !== undefined) data.costPrice = toMoney(patch.costPrice);
      if (patch.sellPrice !== undefined) data.sellPrice = toMoney(patch.sellPrice);
      if (patch.taxRate !== undefined) data.taxRate = toMoney(patch.taxRate);
      if (patch.lowStockAlert !== undefined) data.lowStockAlert = toStock(patch.lowStockAlert);
      if (patch.barcode !== undefined) data.barcode = patch.barcode;
      if (patch.imageUrl !== undefined) data.imageUrl = patch.imageUrl;
      if (patch.isActive !== undefined) data.isActive = patch.isActive;
      if (patch.metadata !== undefined) data.metadata = patch.metadata;

      return tx.product.update({ where: { id: productId }, data });
    });
  }

  /** Transactional soft-archive of a product. */
  async archiveProduct(productId: string): Promise<Product> {
    return this.runInTx(async (tx) => {
      return tx.product.update({ where: { id: productId }, data: { isActive: false } });
    });
  }

  /** Transactional idempotent batched seeding of template SKUs + opening stock movements. */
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
    return this.runInTx(async (tx) => {
      const hasRawLock = typeof (tx as unknown as { $queryRaw?: unknown }).$queryRaw === 'function';
      const toMoney = (v: number) => (hasRawLock ? toMoneyDecimal(v) : toMoneyDecimal(v).toNumber());
      const toStock = (v: number) => (hasRawLock ? toStockDecimal(v) : toStockDecimal(v).toNumber());

      const skuKeys = skus.map((s) => s.sku);
      const existing = await tx.product.findMany({
        where: { storeId, sku: { in: skuKeys } },
        select: { sku: true },
      });
      const existingSkus = new Set(existing.map((p) => p.sku));
      const missing = skus.filter((s) => !existingSkus.has(s.sku));

      if (missing.length === 0) {
        return { created: 0, skipped: skus.length };
      }

      const createdProducts = await tx.product.createManyAndReturn({
        data: missing.map((sku) => ({
          storeId,
          sku: sku.sku,
          name: sku.name,
          category: sku.category,
          unit: sku.unit,
          costPrice: toMoney(sku.costPrice),
          sellPrice: toMoney(sku.sellPrice),
          taxRate: toMoney(sku.taxRate),
          openingStock: toStock(sku.openingStock),
          currentStock: toStock(sku.openingStock),
          lowStockAlert: toStock(sku.lowStockAlert),
          isService: sku.isService ?? false,
          source: 'TEMPLATE',
          metadata: { templateKey, editable: true },
        })),
        skipDuplicates: true,
        select: { id: true, sku: true, openingStock: true },
      });

      const openingMovements = createdProducts
        .filter((p) => Number(p.openingStock) > 0)
        .map((p) => ({
          storeId,
          productId: p.id,
          type: 'OPENING',
          quantity: p.openingStock,
          balance: p.openingStock,
          source: 'SYSTEM',
          note: `Opening stock from template "${templateName}"`,
        }));

      if (openingMovements.length > 0) {
        await tx.stockMovement.createMany({ data: openingMovements });
      }

      const created = createdProducts.length;
      return { created, skipped: skus.length - created };
    });
  }

  // ─── Internal Helpers ──────────────────────────────────────────────────────

  private async findExistingSale(
    client: Prisma.TransactionClient | PrismaClient,
    eventId?: string,
    externalOrderId?: string,
  ): Promise<{ sale: Sale; customer: Customer | null; items: SaleItem[] } | null> {
    if (!client.sale) {
      return null;
    }

    if (typeof client.sale.findUnique === 'function') {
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

    if (typeof client.sale.findFirst === 'function') {
      const orConditions: Array<Record<string, unknown>> = [];
      if (eventId) orConditions.push({ eventId });
      if (externalOrderId) {
        orConditions.push({ externalOrderId });
        orConditions.push({ metadata: { path: ['ondc_order_id'], equals: externalOrderId } });
      }
      if (orConditions.length > 0) {
        const found = await client.sale.findFirst({
          where: { OR: orConditions as never },
        });
        if (found) {
          return { sale: found, customer: null, items: [] };
        }
      }
    }

    return null;
  }

  private async ensureCustomerInTx(
    tx: Prisma.TransactionClient,
    phone: string,
    name?: string,
    mode?: string,
    hasRawLock: boolean = true,
  ): Promise<Customer> {
    const zeroMoney = (hasRawLock ? toMoneyDecimal(0) : 0) as Prisma.Decimal;
    if (typeof tx.customer.upsert === 'function') {
      return tx.customer.upsert({
        where: { phone },
        create: {
          phone,
          name: name ?? null,
          totalSales: zeroMoney,
          totalOrders: 0,
          averageOrderValue: zeroMoney,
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
        totalSales: zeroMoney,
        totalOrders: 0,
        averageOrderValue: zeroMoney,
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
        SELECT "id", "phone", "name", "totalSales", "totalOrders", "preferredMode", "lastOrderAt", "metadata"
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
      name: customer.name ?? null,
      totalSales: customer.totalSales ?? 0,
      totalOrders: customer.totalOrders ?? 0,
      preferredMode: customer.preferredMode ?? null,
      lastOrderAt: customer.lastOrderAt ?? null,
      metadata: customer.metadata ?? null,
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
  ): Promise<{ id: string; sku: string; name: string; currentStock: Prisma.Decimal.Value; lowStockAlert: Prisma.Decimal.Value; isService: boolean } | null> {
    if (productId) {
      return tx.product.findFirst({ where: { id: productId, storeId }, select: LEAN_PRODUCT_SELECT });
    }
    if (sku) {
      const exact = await tx.product.findUnique({ where: { storeId_sku: { storeId, sku } }, select: LEAN_PRODUCT_SELECT });
      if (exact) return exact;

      const normalized = sku.toLowerCase().replace(/[^a-z0-9]/g, '');
      const candidates = await tx.product.findMany({ where: { storeId, isActive: true }, select: LEAN_PRODUCT_SELECT });
      const byNormalized = candidates.find((p) => p.sku.toLowerCase().replace(/[^a-z0-9]/g, '') === normalized);
      if (byNormalized) return byNormalized;
      const lower = sku.toLowerCase();
      return candidates.find((p) => p.name.toLowerCase().includes(lower)) ?? null;
    }
    return null;
  }
}
