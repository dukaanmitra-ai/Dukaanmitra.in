import { Router, Response } from 'express';
import { PrismaClient } from '@prisma/client';
import { ZodError } from 'zod';
import { EventRouter } from '../../core/events/event-router';
import { InventoryService } from '../../core/services/inventory.service';
import { AuthenticatedRequest, requireAuth, requireRoles } from '../middleware/auth.middleware';
import {
  CreateStoreSchema,
  UpdateStoreSchema,
  CreateCustomerSchema,
  UpdateCustomerSchema,
  CreateLedgerEntrySchema,
  CreatePaymentSchema,
  CreateProductSchema,
  UpdateProductSchema,
  CreateStockMovementSchema,
  CreateKnowledgeDocSchema,
} from '../../core/contracts/canonical.contract';

function handleRouteError(res: Response, error: unknown): void {
  if (error instanceof ZodError) {
    res.status(400).json({
      success: false,
      error: 'Validation failed',
      details: error.flatten(),
    });
    return;
  }
  const message = error instanceof Error ? error.message : 'Internal server error';
  const status = (error as any)?.statusCode ?? 400;
  res.status(status).json({ success: false, error: message });
}

class HttpError extends Error {
  constructor(public statusCode: number, message: string) {
    super(message);
  }
}

function generateSku(name: string): string {
  const slug = name
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 18);
  const suffix = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `${slug || 'SKU'}-${suffix}`;
}

export function createCanonicalRoutes(prisma: PrismaClient, _eventRouter?: EventRouter): Router {
  const router = Router();
  const inventory = new InventoryService(prisma);

  // Every canonical endpoint requires authentication
  router.use(requireAuth);

  // ─── Stores ────────────────────────────────────────────────────────────────

  router.get(
    '/stores',
    requireRoles('SUPER_ADMIN', 'STORE_OWNER', 'STORE_MANAGER', 'STAFF', 'VIEWER'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const actor = req.actor!;
        const where: Record<string, any> = { isActive: true };
        if (actor.role !== 'SUPER_ADMIN') {
          if (actor.storeId) {
            where.id = actor.storeId;
          } else {
            where.ownerId = actor.actorId;
          }
        }
        const stores = await prisma.store.findMany({
          where,
          orderBy: { createdAt: 'desc' },
        });
        res.json({ success: true, stores });
      } catch (error) {
        handleRouteError(res, error);
      }
    }
  );

  router.post(
    '/stores',
    requireRoles('SUPER_ADMIN', 'STORE_OWNER'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const data = CreateStoreSchema.parse(req.body);
        const actor = req.actor!;

        const store = await prisma.$transaction(async (tx) => {
          const existing = await tx.store.findUnique({ where: { phone: data.phone } });
          if (existing) {
            throw new HttpError(409, `Store with phone '${data.phone}' already exists`);
          }

          const created = await tx.store.create({
            data: {
              name: data.name,
              phone: data.phone,
              ownerId: data.ownerId ?? actor.actorId,
              type: data.type,
              address: data.address,
              gstin: data.gstin,
              currency: data.currency,
              settings: data.settings as any,
              isActive: true,
              onboardedAt: new Date(),
            },
          });

          await tx.auditLog.create({
            data: {
              storeId: created.id,
              actorId: actor.actorId,
              actorRole: actor.role,
              action: 'store.created',
              entityType: 'store',
              entityId: created.id,
              details: { name: created.name, type: created.type },
            },
          });

          return created;
        });

        if (data.templateKey) {
          await inventory.seedFromTemplate(store.id, data.templateKey);
        }

        res.status(201).json({ success: true, store });
      } catch (error) {
        handleRouteError(res, error);
      }
    }
  );

  router.get(
    '/stores/:storeId',
    requireRoles('SUPER_ADMIN', 'STORE_OWNER', 'STORE_MANAGER', 'STAFF', 'VIEWER'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const store = await prisma.store.findUnique({ where: { id: req.params.storeId } });
        if (!store || !store.isActive) {
          res.status(404).json({ success: false, error: 'Store not found' });
          return;
        }
        res.json({ success: true, store });
      } catch (error) {
        handleRouteError(res, error);
      }
    }
  );

  router.patch(
    '/stores/:storeId',
    requireRoles('SUPER_ADMIN', 'STORE_OWNER', 'STORE_MANAGER'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const patch = UpdateStoreSchema.parse(req.body);
        const actor = req.actor!;
        const existing = await prisma.store.findUnique({ where: { id: req.params.storeId } });
        if (!existing || !existing.isActive) {
          res.status(404).json({ success: false, error: 'Store not found' });
          return;
        }

        const store = await prisma.$transaction(async (tx) => {
          const updated = await tx.store.update({
            where: { id: req.params.storeId },
            data: patch as any,
          });
          await tx.auditLog.create({
            data: {
              storeId: updated.id,
              actorId: actor.actorId,
              actorRole: actor.role,
              action: 'store.updated',
              entityType: 'store',
              entityId: updated.id,
              details: patch as any,
            },
          });
          return updated;
        });

        res.json({ success: true, store });
      } catch (error) {
        handleRouteError(res, error);
      }
    }
  );

  router.post(
    '/stores/:storeId/archive',
    requireRoles('SUPER_ADMIN', 'STORE_OWNER'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const actor = req.actor!;
        const existing = await prisma.store.findUnique({ where: { id: req.params.storeId } });
        if (!existing) {
          res.status(404).json({ success: false, error: 'Store not found' });
          return;
        }

        const store = await prisma.$transaction(async (tx) => {
          const archived = await tx.store.update({
            where: { id: req.params.storeId },
            data: { isActive: false },
          });
          await tx.auditLog.create({
            data: {
              storeId: archived.id,
              actorId: actor.actorId,
              actorRole: actor.role,
              action: 'store.archived',
              entityType: 'store',
              entityId: archived.id,
            },
          });
          return archived;
        });

        res.json({ success: true, store });
      } catch (error) {
        handleRouteError(res, error);
      }
    }
  );

  router.get(
    '/stores/:storeId/summary',
    requireRoles('SUPER_ADMIN', 'STORE_OWNER', 'STORE_MANAGER', 'STAFF', 'VIEWER'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const { storeId } = req.params;
        const store = await prisma.store.findUnique({ where: { id: storeId } });
        if (!store || !store.isActive) {
          res.status(404).json({ success: false, error: 'Store not found' });
          return;
        }

        const [products, customers, sales] = await Promise.all([
          prisma.product.findMany({ where: { storeId, isActive: true } }),
          prisma.customer.findMany({ where: { storeId, isActive: true } }),
          prisma.sale.findMany({ where: { storeId } }),
        ]);

        const totalSales = sales
          .filter((s) => s.type === 'SALE' || s.type === 'UDHAAR')
          .reduce((acc, s) => acc + s.amount, 0);
        const totalUdhaar = customers.reduce((acc, c) => acc + (c.balance > 0 ? c.balance : 0), 0);
        const totalUnits = products.reduce((acc, p) => acc + p.currentStock, 0);
        const lowStock = products.filter((p) => !p.isService && p.currentStock <= p.lowStockAlert);

        res.json({
          success: true,
          summary: {
            storeId,
            storeName: store.name,
            totalSales,
            totalUdhaar,
            customerCount: customers.length,
            productCount: products.length,
            totalUnits,
            lowStockCount: lowStock.length,
            lowStock,
          },
        });
      } catch (error) {
        handleRouteError(res, error);
      }
    }
  );

  // ─── Customers ─────────────────────────────────────────────────────────────

  router.get(
    '/stores/:storeId/customers',
    requireRoles('SUPER_ADMIN', 'STORE_OWNER', 'STORE_MANAGER', 'STAFF', 'VIEWER'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const customers = await prisma.customer.findMany({
          where: { storeId: req.params.storeId, isActive: true },
          orderBy: { updatedAt: 'desc' },
        });
        res.json({ success: true, customers });
      } catch (error) {
        handleRouteError(res, error);
      }
    }
  );

  router.post(
    '/stores/:storeId/customers',
    requireRoles('SUPER_ADMIN', 'STORE_OWNER', 'STORE_MANAGER', 'STAFF'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const data = CreateCustomerSchema.parse(req.body);
        const actor = req.actor!;
        const { storeId } = req.params;

        const customer = await prisma.$transaction(async (tx) => {
          const store = await tx.store.findUnique({ where: { id: storeId } });
          if (!store || !store.isActive) {
            throw new HttpError(404, 'Store not found');
          }

          const existing = await tx.customer.findUnique({ where: { phone: data.phone } });
          let record;
          if (existing) {
            record = await tx.customer.update({
              where: { id: existing.id },
              data: {
                storeId,
                name: data.name,
                status: data.status,
                preferredMode: data.preferredMode ?? existing.preferredMode,
                isActive: true,
                metadata: data.metadata ? (data.metadata as any) : existing.metadata,
              },
            });
          } else {
            record = await tx.customer.create({
              data: {
                storeId,
                phone: data.phone,
                name: data.name,
                balance: data.balance,
                status: data.status,
                preferredMode: data.preferredMode,
                isActive: true,
                metadata: data.metadata as any,
              },
            });
          }

          await tx.auditLog.create({
            data: {
              storeId,
              actorId: actor.actorId,
              actorRole: actor.role,
              action: existing ? 'customer.reactivated' : 'customer.created',
              entityType: 'customer',
              entityId: record.id,
              details: { phone: record.phone, name: record.name },
            },
          });

          return record;
        });

        res.status(201).json({ success: true, customer });
      } catch (error) {
        handleRouteError(res, error);
      }
    }
  );

  router.get(
    '/stores/:storeId/customers/:customerId',
    requireRoles('SUPER_ADMIN', 'STORE_OWNER', 'STORE_MANAGER', 'STAFF', 'VIEWER'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const customer = await prisma.customer.findFirst({
          where: { id: req.params.customerId, storeId: req.params.storeId, isActive: true },
        });
        if (!customer) {
          res.status(404).json({ success: false, error: 'Customer not found' });
          return;
        }
        res.json({ success: true, customer });
      } catch (error) {
        handleRouteError(res, error);
      }
    }
  );

  router.patch(
    '/stores/:storeId/customers/:customerId',
    requireRoles('SUPER_ADMIN', 'STORE_OWNER', 'STORE_MANAGER'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const patch = UpdateCustomerSchema.parse(req.body);
        const actor = req.actor!;
        const { storeId, customerId } = req.params;

        const existing = await prisma.customer.findFirst({
          where: { id: customerId, storeId, isActive: true },
        });
        if (!existing) {
          res.status(404).json({ success: false, error: 'Customer not found' });
          return;
        }

        const customer = await prisma.$transaction(async (tx) => {
          const updated = await tx.customer.update({
            where: { id: customerId },
            data: patch as any,
          });
          await tx.auditLog.create({
            data: {
              storeId,
              actorId: actor.actorId,
              actorRole: actor.role,
              action: 'customer.updated',
              entityType: 'customer',
              entityId: updated.id,
              details: patch as any,
            },
          });
          return updated;
        });

        res.json({ success: true, customer });
      } catch (error) {
        handleRouteError(res, error);
      }
    }
  );

  router.post(
    '/stores/:storeId/customers/:customerId/archive',
    requireRoles('SUPER_ADMIN', 'STORE_OWNER', 'STORE_MANAGER'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const actor = req.actor!;
        const { storeId, customerId } = req.params;
        const existing = await prisma.customer.findFirst({ where: { id: customerId, storeId } });
        if (!existing) {
          res.status(404).json({ success: false, error: 'Customer not found' });
          return;
        }

        const customer = await prisma.$transaction(async (tx) => {
          const archived = await tx.customer.update({
            where: { id: customerId },
            data: { isActive: false },
          });
          await tx.auditLog.create({
            data: {
              storeId,
              actorId: actor.actorId,
              actorRole: actor.role,
              action: 'customer.archived',
              entityType: 'customer',
              entityId: archived.id,
            },
          });
          return archived;
        });

        res.json({ success: true, customer });
      } catch (error) {
        handleRouteError(res, error);
      }
    }
  );

  // ─── Ledger / Sales / Udhaar Payments (Transactional & Append-Only) ───────

  const listLedgerHandler = async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { storeId } = req.params;
      const limit = Math.min(Math.max(Number(req.query.limit ?? 100), 1), 500);
      const type = typeof req.query.type === 'string' ? req.query.type.toUpperCase() : undefined;
      const customerId = typeof req.query.customerId === 'string' ? req.query.customerId : undefined;

      const where: Record<string, any> = { storeId };
      if (type) where.type = type;
      if (customerId) where.customerId = customerId;

      const entries = await prisma.sale.findMany({
        where,
        include: { items: true, customer: true },
        orderBy: { createdAt: 'desc' },
        take: limit,
      });

      res.json({ success: true, entries, sales: entries });
    } catch (error) {
      handleRouteError(res, error);
    }
  };

  router.get(
    '/stores/:storeId/ledger',
    requireRoles('SUPER_ADMIN', 'STORE_OWNER', 'STORE_MANAGER', 'STAFF', 'VIEWER'),
    listLedgerHandler
  );
  router.get(
    '/stores/:storeId/sales',
    requireRoles('SUPER_ADMIN', 'STORE_OWNER', 'STORE_MANAGER', 'STAFF', 'VIEWER'),
    listLedgerHandler
  );

  const createLedgerHandler = async (req: AuthenticatedRequest, res: Response) => {
    try {
      const data = CreateLedgerEntrySchema.parse(req.body);
      const actor = req.actor!;
      const { storeId } = req.params;

      const result = await prisma.$transaction(async (tx) => {
        const store = await tx.store.findUnique({ where: { id: storeId } });
        if (!store || !store.isActive) {
          throw new HttpError(404, 'Store not found');
        }

        // 1. Resolve or upsert customer if identified
        let customer = null;
        if (data.customerId) {
          customer = await tx.customer.findFirst({ where: { id: data.customerId, storeId } });
          if (!customer) throw new HttpError(404, `Customer '${data.customerId}' not found in store`);
        } else if (data.customerPhone) {
          customer = await tx.customer.findUnique({ where: { phone: data.customerPhone } });
          if (!customer) {
            customer = await tx.customer.create({
              data: {
                storeId,
                phone: data.customerPhone,
                name: data.customerName ?? data.customerPhone,
                balance: 0,
                status: 'new',
                isActive: true,
              },
            });
          } else if (!customer.storeId) {
            customer = await tx.customer.update({
              where: { id: customer.id },
              data: { storeId, name: customer.name ?? data.customerName },
            });
          }
        }

        // 2. Append-only ledger entry (Sale)
        const sale = await tx.sale.create({
          data: {
            storeId,
            customerId: customer?.id,
            customerPhone: data.customerPhone ?? customer?.phone,
            customerName: data.customerName ?? customer?.name,
            type: data.type,
            amount: data.amount,
            mode: data.mode,
            source: data.source,
            note: data.note,
            actorId: actor.actorId,
            confidence: data.confidence,
            eventId: data.eventId,
            metadata: data.metadata as any,
          },
        });

        // 3. Atomic customer balance & lifetime totals update
        let updatedCustomer = customer;
        if (customer) {
          const balanceDelta =
            data.type === 'UDHAAR'
              ? data.amount
              : data.type === 'PAYMENT' || data.type === 'REFUND'
                ? -data.amount
                : 0;

          const isRevenueTx = data.type === 'SALE' || data.type === 'UDHAAR';
          const newTotalSales = customer.totalSales + (isRevenueTx ? data.amount : 0);
          const newTotalOrders = customer.totalOrders + 1;

          updatedCustomer = await tx.customer.update({
            where: { id: customer.id },
            data: {
              balance: { increment: balanceDelta },
              totalSales: newTotalSales,
              totalOrders: newTotalOrders,
              averageOrderValue: newTotalOrders > 0 ? newTotalSales / newTotalOrders : 0,
              lastOrderAt: new Date(),
              lastPaymentAt: data.type === 'PAYMENT' ? new Date() : customer.lastPaymentAt,
              preferredMode: data.mode,
            },
          });
        }

        // 4. Deterministic line items & atomic stock decrements
        const createdItems = [];
        const stockMovements = [];
        if (data.items && data.items.length > 0) {
          for (const item of data.items) {
            let product = null;
            if (item.productId) {
              product = await tx.product.findFirst({ where: { id: item.productId, storeId, isActive: true } });
            } else if (item.sku) {
              product = await tx.product.findUnique({ where: { storeId_sku: { storeId, sku: item.sku } } });
            }

            if (!product) {
              throw new HttpError(404, `Product not found for line item (${item.productId ?? item.sku})`);
            }

            const unitPrice = item.unitPrice ?? product.sellPrice;
            const lineTotal = Number((unitPrice * item.quantity).toFixed(2));

            const saleItem = await tx.saleItem.create({
              data: {
                saleId: sale.id,
                productId: product.id,
                quantity: item.quantity,
                unitPrice,
                lineTotal,
              },
            });
            createdItems.push(saleItem);

            if (!product.isService && (data.type === 'SALE' || data.type === 'UDHAAR')) {
              const newStock = product.currentStock - item.quantity;
              if (newStock < 0) {
                throw new HttpError(
                  400,
                  `Insufficient stock for '${product.name}' (available: ${product.currentStock}, requested: ${item.quantity})`
                );
              }
              const updatedProd = await tx.product.update({
                where: { id: product.id },
                data: { currentStock: newStock },
              });
              const movement = await tx.stockMovement.create({
                data: {
                  storeId,
                  productId: product.id,
                  type: 'SALE_OUT',
                  quantity: -item.quantity,
                  balance: updatedProd.currentStock,
                  refType: 'SALE',
                  refId: sale.id,
                  actorId: actor.actorId,
                  source: data.source,
                  note: data.note ?? `Sale ${sale.id}`,
                },
              });
              stockMovements.push(movement);
            }
          }
        }

        // 5. Append-only AuditLog
        await tx.auditLog.create({
          data: {
            storeId,
            actorId: actor.actorId,
            actorRole: actor.role,
            action: `ledger.${data.type.toLowerCase()}.created`,
            entityType: 'sale',
            entityId: sale.id,
            details: {
              type: data.type,
              amount: data.amount,
              customerId: updatedCustomer?.id,
              itemCount: createdItems.length,
            },
          },
        });

        return { entry: { ...sale, items: createdItems }, customer: updatedCustomer, stockMovements };
      });

      res.status(201).json({ success: true, ...result });
    } catch (error) {
      handleRouteError(res, error);
    }
  };

  router.post(
    '/stores/:storeId/ledger',
    requireRoles('SUPER_ADMIN', 'STORE_OWNER', 'STORE_MANAGER', 'STAFF'),
    createLedgerHandler
  );
  router.post(
    '/stores/:storeId/sales',
    requireRoles('SUPER_ADMIN', 'STORE_OWNER', 'STORE_MANAGER', 'STAFF'),
    createLedgerHandler
  );

  router.post(
    '/stores/:storeId/payments',
    requireRoles('SUPER_ADMIN', 'STORE_OWNER', 'STORE_MANAGER', 'STAFF'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const payment = CreatePaymentSchema.parse(req.body);
        req.body = { ...payment, type: 'PAYMENT' };
        await createLedgerHandler(req, res);
      } catch (error) {
        handleRouteError(res, error);
      }
    }
  );

  // ─── Products ──────────────────────────────────────────────────────────────

  router.get(
    '/stores/:storeId/products',
    requireRoles('SUPER_ADMIN', 'STORE_OWNER', 'STORE_MANAGER', 'STAFF', 'VIEWER'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
        const products = await prisma.product.findMany({
          where: { storeId: req.params.storeId, isActive: true },
          orderBy: [{ category: 'asc' }, { name: 'asc' }],
        });
        const filtered = q
          ? products.filter(
              (p) =>
                p.name.toLowerCase().includes(q) ||
                p.sku.toLowerCase().includes(q) ||
                (p.barcode && p.barcode.toLowerCase().includes(q))
            )
          : products;
        res.json({ success: true, products: filtered });
      } catch (error) {
        handleRouteError(res, error);
      }
    }
  );

  router.post(
    '/stores/:storeId/products',
    requireRoles('SUPER_ADMIN', 'STORE_OWNER', 'STORE_MANAGER', 'STAFF'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const data = CreateProductSchema.parse(req.body);
        const actor = req.actor!;
        const { storeId } = req.params;
        const sku = data.sku || generateSku(data.name);

        const product = await prisma.$transaction(async (tx) => {
          const store = await tx.store.findUnique({ where: { id: storeId } });
          if (!store || !store.isActive) {
            throw new HttpError(404, 'Store not found');
          }

          const created = await tx.product.create({
            data: {
              storeId,
              sku,
              name: data.name,
              hsn: data.hsn,
              category: data.category,
              unit: data.unit,
              packSize: data.packSize,
              costPrice: data.costPrice,
              sellPrice: data.sellPrice,
              taxRate: data.taxRate,
              openingStock: data.openingStock,
              currentStock: data.openingStock,
              lowStockAlert: data.lowStockAlert,
              barcode: data.barcode,
              imageUrl: data.imageUrl,
              isService: data.isService,
              source: data.source,
              metadata: data.metadata as any,
              isActive: true,
            },
          });

          if (data.openingStock > 0) {
            await tx.stockMovement.create({
              data: {
                storeId,
                productId: created.id,
                type: 'OPENING',
                quantity: data.openingStock,
                balance: data.openingStock,
                actorId: actor.actorId,
                source: data.source,
                note: 'Opening stock',
              },
            });
          }

          await tx.auditLog.create({
            data: {
              storeId,
              actorId: actor.actorId,
              actorRole: actor.role,
              action: 'product.created',
              entityType: 'product',
              entityId: created.id,
              details: { sku: created.sku, name: created.name, openingStock: data.openingStock },
            },
          });

          return created;
        });

        res.status(201).json({ success: true, product });
      } catch (error) {
        handleRouteError(res, error);
      }
    }
  );

  router.get(
    '/stores/:storeId/products/:productId',
    requireRoles('SUPER_ADMIN', 'STORE_OWNER', 'STORE_MANAGER', 'STAFF', 'VIEWER'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const product = await prisma.product.findFirst({
          where: { id: req.params.productId, storeId: req.params.storeId, isActive: true },
        });
        if (!product) {
          res.status(404).json({ success: false, error: 'Product not found' });
          return;
        }
        res.json({ success: true, product });
      } catch (error) {
        handleRouteError(res, error);
      }
    }
  );

  router.patch(
    '/stores/:storeId/products/:productId',
    requireRoles('SUPER_ADMIN', 'STORE_OWNER', 'STORE_MANAGER'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        if (req.body && ('currentStock' in req.body || 'quantity' in req.body)) {
          res.status(400).json({
            success: false,
            error: 'Use POST /stock-movements to adjust product stock; direct stock edits are disallowed to preserve the ledger.',
          });
          return;
        }
        const patch = UpdateProductSchema.parse(req.body);
        const actor = req.actor!;
        const { storeId, productId } = req.params;

        const existing = await prisma.product.findFirst({
          where: { id: productId, storeId, isActive: true },
        });
        if (!existing) {
          res.status(404).json({ success: false, error: 'Product not found' });
          return;
        }

        const product = await prisma.$transaction(async (tx) => {
          const updated = await tx.product.update({
            where: { id: productId },
            data: patch as any,
          });
          await tx.auditLog.create({
            data: {
              storeId,
              actorId: actor.actorId,
              actorRole: actor.role,
              action: 'product.updated',
              entityType: 'product',
              entityId: updated.id,
              details: patch as any,
            },
          });
          return updated;
        });

        res.json({ success: true, product });
      } catch (error) {
        handleRouteError(res, error);
      }
    }
  );

  router.post(
    '/stores/:storeId/products/:productId/archive',
    requireRoles('SUPER_ADMIN', 'STORE_OWNER', 'STORE_MANAGER'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const actor = req.actor!;
        const { storeId, productId } = req.params;
        const existing = await prisma.product.findFirst({ where: { id: productId, storeId } });
        if (!existing) {
          res.status(404).json({ success: false, error: 'Product not found' });
          return;
        }

        const product = await prisma.$transaction(async (tx) => {
          const archived = await tx.product.update({
            where: { id: productId },
            data: { isActive: false },
          });
          await tx.auditLog.create({
            data: {
              storeId,
              actorId: actor.actorId,
              actorRole: actor.role,
              action: 'product.archived',
              entityType: 'product',
              entityId: archived.id,
            },
          });
          return archived;
        });

        res.json({ success: true, product });
      } catch (error) {
        handleRouteError(res, error);
      }
    }
  );

  // ─── Stock Movements (Transactional) ───────────────────────────────────────

  router.get(
    '/stores/:storeId/stock-movements',
    requireRoles('SUPER_ADMIN', 'STORE_OWNER', 'STORE_MANAGER', 'STAFF', 'VIEWER'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const limit = Math.min(Math.max(Number(req.query.limit ?? 100), 1), 500);
        const productId = typeof req.query.productId === 'string' ? req.query.productId : undefined;
        const where: Record<string, any> = { storeId: req.params.storeId };
        if (productId) where.productId = productId;

        const movements = await prisma.stockMovement.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          take: limit,
        });
        res.json({ success: true, movements });
      } catch (error) {
        handleRouteError(res, error);
      }
    }
  );

  router.post(
    '/stores/:storeId/stock-movements',
    requireRoles('SUPER_ADMIN', 'STORE_OWNER', 'STORE_MANAGER', 'STAFF'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const data = CreateStockMovementSchema.parse(req.body);
        const actor = req.actor!;
        const { storeId } = req.params;

        const result = await prisma.$transaction(async (tx) => {
          let product = null;
          if (data.productId) {
            product = await tx.product.findFirst({ where: { id: data.productId, storeId, isActive: true } });
          } else if (data.sku) {
            product = await tx.product.findUnique({ where: { storeId_sku: { storeId, sku: data.sku } } });
          }

          if (!product) {
            throw new HttpError(404, 'Product not found');
          }

          const delta = data.type === 'SALE_OUT' ? -Math.abs(data.quantity) : data.quantity;
          const newStock = product.currentStock + delta;
          if (newStock < 0) {
            throw new HttpError(400, `Stock cannot become negative (current: ${product.currentStock}, delta: ${delta})`);
          }

          const updatedProduct = await tx.product.update({
            where: { id: product.id },
            data: { currentStock: newStock },
          });

          const movement = await tx.stockMovement.create({
            data: {
              storeId,
              productId: product.id,
              type: data.type,
              quantity: delta,
              balance: updatedProduct.currentStock,
              refType: data.refType ?? 'MANUAL',
              refId: data.refId,
              actorId: actor.actorId,
              source: data.source,
              note: data.note,
            },
          });

          await tx.auditLog.create({
            data: {
              storeId,
              actorId: actor.actorId,
              actorRole: actor.role,
              action: 'stock.moved',
              entityType: 'product',
              entityId: product.id,
              details: { type: data.type, delta, newStock: updatedProduct.currentStock, note: data.note },
            },
          });

          return {
            movement,
            product: updatedProduct,
            lowStock: !updatedProduct.isService && updatedProduct.currentStock <= updatedProduct.lowStockAlert,
          };
        });

        res.status(201).json({ success: true, ...result });
      } catch (error) {
        handleRouteError(res, error);
      }
    }
  );

  // ─── Knowledge & Audit Logs ────────────────────────────────────────────────

  router.get(
    '/stores/:storeId/knowledge',
    requireRoles('SUPER_ADMIN', 'STORE_OWNER', 'STORE_MANAGER', 'STAFF', 'VIEWER'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
        const docs = await prisma.knowledgeDoc.findMany({
          where: { storeId: req.params.storeId },
          orderBy: { updatedAt: 'desc' },
        });
        const filtered = q
          ? docs.filter(
              (d) =>
                d.title.toLowerCase().includes(q) ||
                d.content.toLowerCase().includes(q) ||
                d.tags.some((t) => t.toLowerCase().includes(q))
            )
          : docs;
        res.json({ success: true, docs: filtered });
      } catch (error) {
        handleRouteError(res, error);
      }
    }
  );

  router.post(
    '/stores/:storeId/knowledge',
    requireRoles('SUPER_ADMIN', 'STORE_OWNER', 'STORE_MANAGER'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const data = CreateKnowledgeDocSchema.parse(req.body);
        const actor = req.actor!;
        const { storeId } = req.params;

        const doc = await prisma.$transaction(async (tx) => {
          const created = await tx.knowledgeDoc.create({
            data: {
              storeId,
              kind: data.kind,
              title: data.title,
              content: data.content,
              tags: data.tags,
              source: data.source,
            },
          });
          await tx.auditLog.create({
            data: {
              storeId,
              actorId: actor.actorId,
              actorRole: actor.role,
              action: 'knowledge.created',
              entityType: 'knowledge_doc',
              entityId: created.id,
              details: { title: created.title, kind: created.kind },
            },
          });
          return created;
        });

        res.status(201).json({ success: true, doc });
      } catch (error) {
        handleRouteError(res, error);
      }
    }
  );

  router.get(
    '/stores/:storeId/audit',
    requireRoles('SUPER_ADMIN', 'STORE_OWNER', 'STORE_MANAGER'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const limit = Math.min(Math.max(Number(req.query.limit ?? 100), 1), 500);
        const logs = await prisma.auditLog.findMany({
          where: { storeId: req.params.storeId },
          orderBy: { createdAt: 'desc' },
          take: limit,
        });
        res.json({ success: true, logs });
      } catch (error) {
        handleRouteError(res, error);
      }
    }
  );

  return router;
}
