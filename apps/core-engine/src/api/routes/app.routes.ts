import { Router, Request, Response } from 'express';
import axios from 'axios';
import { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { EventRouter } from '../../core/events/event-router';
import { InventoryService, BulkImportRequestSchema, StrictProductEditSchema } from '../../core/services/inventory.service';
import { PosCheckoutService } from '../../core/services/pos-checkout.service';
import { generateGstInvoicePdfBuffer } from '../../core/services/invoice-pdf.service';
import { QuotaService } from '../../core/services/quota.service';
import { StaffService } from '../../core/services/staff.service';
import { SubscriptionService } from '../../core/services/subscription.service';
import { CANONICAL_PLANS } from '../../core/services/plan.service';
import { listTemplates, getTemplate } from '../../core/templates/business-templates';
import {
  EventType, EventSource, SaleAddSchema, InventoryIntentSchema, OnboardStartSchema, KnowledgeCapturedSchema,
} from '../../core/events/types';
import {
  AuthenticatedRequest,
  createActorMiddleware,
  requireRole,
  stripSensitiveProductFields,
} from '../middleware/rbac.middleware';
import {
  requireMerchantAuth,
  requireStoreOwnership,
  requireBodyStoreOwnership,
  verifyStoreOwnership,
} from '../middleware/auth.middleware';

const AnnotationCreateSchema = z.object({
  assetId: z.string().min(1).optional(),
  label: z.string().min(1).max(200),
  box: z.record(z.unknown()).optional(),
  note: z.string().max(1000).optional(),
  target: z.enum(['MEDIA', 'PRODUCT', 'KNOWLEDGE_DOC']).default('MEDIA'),
  targetId: z.string().min(1).optional(),
});

export function createAppRoutes(eventRouter: EventRouter, prisma: PrismaClient): Router {
  const router = Router();
  const inventory = new InventoryService(prisma);
  const posCheckout = new PosCheckoutService(prisma);
  const quotaService = new QuotaService(prisma);
  const staffService = new StaffService(prisma, eventRouter);
  const subscriptionService = new SubscriptionService(prisma);
  const merchantAuth = requireMerchantAuth();
  const storeOwnership = requireStoreOwnership(prisma, 'storeId');

  // Attach verified RBAC/merchant actor context on all API routes
  router.use(createActorMiddleware(prisma));

  const merchantOrStaffAuth = (req: AuthenticatedRequest, res: Response, next: any) => {
    if (req.merchant) {
      return next();
    }
    return merchantAuth(req, res, next);
  };

  // ─── Public health & template catalog reads ───────────────────────────────

  router.get('/health', (_req: Request, res: Response) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  /** List pre-generated business templates (kirana, pharmacy, salon, ...). */
  router.get('/templates', (_req: Request, res: Response) => {
    res.json({ success: true, templates: listTemplates() });
  });

  router.get('/templates/:key', (req: Request, res: Response) => {
    const template = getTemplate(req.params.key);
    if (!template) return res.status(404).json({ success: false, error: 'Unknown template' });
    res.json({ success: true, template });
  });

  // ─── Authenticated merchant routes ────────────────────────────────────────

  router.post(
    '/sales',
    merchantOrStaffAuth,
    requireBodyStoreOwnership(prisma, { required: false }),
    requireRole('OWNER', 'MANAGER', 'CASHIER'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const eventData = SaleAddSchema.parse({
          type: EventType.SALE_ADD,
          source: EventSource.APP,
          payload: {
            ...req.body,
            storeId: req.body?.storeId ?? req.merchant?.storeId ?? req.actor?.storeId,
          },
        });

        const storeId = eventData.payload.storeId || req.actor?.storeId;
        if (storeId) {
          const quota = await quotaService.consumeMonthlyEntry(storeId);
          if (!quota.allowed) {
            return res.status(402).json({
              success: false,
              code: 'QUOTA_EXCEEDED',
              error: `Monthly Khata Basic limit reached (${quota.used} / ${quota.limit} entries used). Upgrade to Merchant Pro (₹299/mo) for unlimited entries.`,
              quota,
              upgradeUrl: quota.upgradeUrl,
            });
          }
        }

        await eventRouter.route(eventData);

        res.status(201).json({
          success: true,
          message: 'Sale recorded successfully',
        });
      } catch (error) {
        console.error('Error recording sale:', error);
        res.status(400).json({
          success: false,
          error: error instanceof Error ? error.message : 'Unknown error',
        });
      }
    }
  );

  // ─── Onboarding (UPI-simple) ───────────────────────────────────────────────

  /** Start onboarding — phone verified like UPI login; optional template pick. */
  router.post('/onboard', merchantOrStaffAuth, async (req: Request, res: Response) => {
    try {
      const event = OnboardStartSchema.parse({
        type: EventType.ONBOARD_START,
        source: EventSource.APP,
        payload: req.body,
      });
      await eventRouter.route(event);
      res.status(202).json({ success: true, message: 'Onboarding started' });
    } catch (error) {
      res.status(400).json({ success: false, error: error instanceof Error ? error.message : 'Unknown error' });
    }
  });

  // ─── Synchronous Transactional POS Checkout & GST Invoicing ───────────────

  /** Atomic POS checkout: Sale + SaleItem + Invoice + StockMovement (SALE_OUT) + stock decrement. */
  router.post('/stores/:storeId/pos/checkout', merchantAuth, storeOwnership, async (req: Request, res: Response) => {
    try {
      const protocol = req.protocol || 'http';
      const host = req.get('host');
      const baseUrl = host ? `${protocol}://${host}` : undefined;
      const result = await posCheckout.checkout(req.params.storeId, {
        ...req.body,
        baseUrl: req.body?.baseUrl ?? baseUrl,
      });
      res.status(201).json({ success: true, ...result });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'POS checkout failed';
      const status = message.includes('Store not found') ? 404 : 400;
      res.status(status).json({ success: false, error: message });
    }
  });

  /** Preview the next sequential financial-year invoice number for a store. */
  router.get('/stores/:storeId/invoices/next-number', merchantAuth, storeOwnership, async (req: Request, res: Response) => {
    try {
      const preview = await posCheckout.getNextInvoiceNumberPreview(req.params.storeId);
      res.json({ success: true, ...preview });
    } catch (error) {
      res.status(400).json({ success: false, error: error instanceof Error ? error.message : 'Unknown error' });
    }
  });

  /** List recent GST invoices for a store. */
  router.get('/stores/:storeId/invoices', merchantAuth, storeOwnership, async (req: Request, res: Response) => {
    try {
      const invoices = await prisma.invoice.findMany({
        where: { storeId: req.params.storeId },
        orderBy: { createdAt: 'desc' },
        take: 50,
      });
      res.json({ success: true, invoices });
    } catch (error) {
      res.status(400).json({ success: false, error: error instanceof Error ? error.message : 'Unknown error' });
    }
  });

  /** Get full invoice JSON including line items. */
  router.get('/invoices/:id', merchantAuth, async (req: Request, res: Response) => {
    try {
      const invoice = await posCheckout.getInvoiceWithItems(req.params.id);
      if (!invoice) {
        return res.status(404).json({ success: false, error: 'Invoice not found' });
      }
      const ownsStore = await verifyStoreOwnership(req.merchant, invoice.storeId, prisma);
      if (!ownsStore) {
        return res.status(403).json({ success: false, error: 'Forbidden: invoice does not belong to caller store' });
      }
      res.json({ success: true, invoice });
    } catch (error) {
      res.status(400).json({ success: false, error: error instanceof Error ? error.message : 'Unknown error' });
    }
  });

  /** Generate and stream downloadable A4 GST Tax Invoice PDF. */
  router.get('/invoices/:id/pdf', merchantAuth, async (req: Request, res: Response) => {
    try {
      const invoice = await posCheckout.getInvoiceWithItems(req.params.id);
      if (!invoice) {
        return res.status(404).json({ success: false, error: 'Invoice not found' });
      }
      const ownsStore = await verifyStoreOwnership(req.merchant, invoice.storeId, prisma);
      if (!ownsStore) {
        return res.status(403).json({ success: false, error: 'Forbidden: invoice does not belong to caller store' });
      }

      const taxSummaryObj = (invoice.taxSummary && typeof invoice.taxSummary === 'object')
        ? (invoice.taxSummary as { slabs?: any[] })
        : {};

      const pdfBuffer = generateGstInvoicePdfBuffer({
        invoiceNumber: invoice.invoiceNumber,
        date: invoice.createdAt,
        storeName: invoice.storeName,
        storeGstin: invoice.storeGstin,
        storeAddress: invoice.store?.address,
        storePhone: invoice.store?.phone,
        customerName: invoice.customerName,
        customerPhone: invoice.customerPhone,
        customerGstin: invoice.customerGstin,
        isInterState: invoice.isInterState,
        paymentMode: invoice.paymentMode,
        items: (invoice.sale?.items || []).map((item: any) => ({
          name: item.name || item.product?.name || 'Item',
          hsn: item.hsn || item.product?.hsn || 'N/A',
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          taxRate: item.taxRate ?? item.product?.taxRate ?? 0,
          taxableValue: item.taxableValue ?? item.lineTotal,
          cgstAmount: item.cgstAmount ?? 0,
          sgstAmount: item.sgstAmount ?? 0,
          igstAmount: item.igstAmount ?? 0,
          lineTotal: item.lineTotal,
        })),
        slabSummary: taxSummaryObj.slabs,
        subtotal: invoice.subtotal,
        cgstAmount: invoice.cgstAmount,
        sgstAmount: invoice.sgstAmount,
        igstAmount: invoice.igstAmount,
        taxAmount: invoice.taxAmount,
        grandTotal: invoice.grandTotal,
      });

      const safeFilename = `GST-Invoice-${invoice.invoiceNumber.replace(/[^a-zA-Z0-9-_]/g, '_')}.pdf`;
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}"`);
      res.setHeader('Content-Length', pdfBuffer.length);
      res.status(200).send(pdfBuffer);
    } catch (error) {
      res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'PDF generation failed' });
    }
  });

  // ─── Inventory: pre-generated + fully editable via API or any AI channel ──

  router.get(
    '/stores/:storeId/inventory',
    merchantOrStaffAuth,
    storeOwnership,
    requireRole('OWNER', 'MANAGER', 'CASHIER', 'VIEWER'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const role = req.actor?.role || 'OWNER';
        const snapshot = await inventory.stockSnapshot(req.params.storeId);
        const sanitized = snapshot.map((item) => stripSensitiveProductFields(item as any, role));
        res.json({ success: true, inventory: sanitized });
      } catch (error) {
        res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'Unknown error' });
      }
    }
  );

  router.get(
    '/stores/:storeId/low-stock',
    merchantOrStaffAuth,
    storeOwnership,
    requireRole('OWNER', 'MANAGER', 'CASHIER', 'VIEWER'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const role = req.actor?.role || 'OWNER';
        const items = await inventory.lowStockProducts(req.params.storeId);
        const sanitized = items.map((item) => stripSensitiveProductFields(item as any, role));
        res.json({ success: true, items: sanitized });
      } catch (error) {
        res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'Unknown error' });
      }
    }
  );

  /** Profit & margin analytics — blocked for CASHIER and VIEWER (HTTP 403). */
  router.get(
    '/stores/:storeId/analytics/margins',
    merchantOrStaffAuth,
    storeOwnership,
    requireRole('OWNER', 'MANAGER'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const products = await inventory.stockSnapshot(req.params.storeId);
        const margins = products.map((p) => {
          const margin = p.sellPrice - p.costPrice;
          const marginPct = p.sellPrice > 0 ? Number(((margin / p.sellPrice) * 100).toFixed(2)) : 0;
          return {
            productId: p.id,
            sku: p.sku,
            name: p.name,
            costPrice: p.costPrice,
            sellPrice: p.sellPrice,
            margin,
            marginPct,
            currentStock: p.currentStock,
          };
        });
        const totalInventoryCost = products.reduce((sum, p) => sum + p.costPrice * p.currentStock, 0);
        const totalInventoryRetail = products.reduce((sum, p) => sum + p.sellPrice * p.currentStock, 0);
        res.json({
          success: true,
          summary: {
            totalInventoryCost,
            totalInventoryRetail,
            estimatedGrossMargin: totalInventoryRetail - totalInventoryCost,
          },
          margins,
        });
      } catch (error) {
        res.status(400).json({ success: false, error: error instanceof Error ? error.message : 'Unknown error' });
      }
    }
  );

  /** Emit a structured inventory intent (ADD/EDIT/STOCK_IN/STOCK_OUT/...). */
  router.post(
    '/inventory/intent',
    merchantOrStaffAuth,
    requireBodyStoreOwnership(prisma, { required: true }),
    requireRole('OWNER', 'MANAGER', 'CASHIER'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const event = InventoryIntentSchema.parse({
          type: EventType.INVENTORY_INTENT,
          source: EventSource.APP,
          payload: { source: 'APP', confidence: 1, ...req.body },
        });
        await eventRouter.route(event);
        res.status(202).json({ success: true, message: 'Inventory intent queued' });
      } catch (error) {
        res.status(400).json({ success: false, error: error instanceof Error ? error.message : 'Unknown error' });
      }
    }
  );

  /** Direct product edit (app UI) with strict allowlist, store ownership & RBAC check. */
  router.patch(
    '/products/:id',
    merchantOrStaffAuth,
    requireRole('OWNER', 'MANAGER'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const existing = await prisma.product.findUnique({
          where: { id: req.params.id },
          select: { id: true, storeId: true },
        });
        if (!existing) {
          return res.status(404).json({ success: false, error: 'Product not found' });
        }

        const ownsStore = await verifyStoreOwnership(req.merchant, existing.storeId, prisma);
        if (!ownsStore) {
          return res.status(403).json({ success: false, error: 'Forbidden: product does not belong to caller store' });
        }

        const parsedPatch = StrictProductEditSchema.safeParse(req.body);
        if (!parsedPatch.success) {
          return res.status(400).json({
            success: false,
            error: 'Invalid or disallowed product fields',
            details: parsedPatch.error.flatten(),
          });
        }

        const product = await inventory.editProduct(req.params.id, parsedPatch.data);
        res.json({ success: true, product });
      } catch (error) {
        res.status(400).json({ success: false, error: error instanceof Error ? error.message : 'Unknown error' });
      }
    }
  );

  router.post(
    '/products/:id/archive',
    merchantOrStaffAuth,
    requireRole('OWNER', 'MANAGER'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const existing = await prisma.product.findUnique({
          where: { id: req.params.id },
          select: { id: true, storeId: true },
        });
        if (!existing) {
          return res.status(404).json({ success: false, error: 'Product not found' });
        }

        const ownsStore = await verifyStoreOwnership(req.merchant, existing.storeId, prisma);
        if (!ownsStore) {
          return res.status(403).json({ success: false, error: 'Forbidden: product does not belong to caller store' });
        }

        await inventory.archiveProduct(req.params.id);
        res.json({ success: true });
      } catch (error) {
        res.status(400).json({ success: false, error: error instanceof Error ? error.message : 'Unknown error' });
      }
    }
  );

  /** Re-seed / extend catalog from a template (idempotent per SKU). */
  router.post(
    '/stores/:storeId/seed',
    merchantOrStaffAuth,
    storeOwnership,
    requireRole('OWNER', 'MANAGER'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const templateKey = typeof req.body?.templateKey === 'string' ? req.body.templateKey : '';
        if (!templateKey) {
          return res.status(400).json({ success: false, error: 'Field "templateKey" is required' });
        }
        const result = await inventory.seedFromTemplate(req.params.storeId, templateKey);
        res.json({ success: true, ...result });
      } catch (error) {
        res.status(400).json({ success: false, error: error instanceof Error ? error.message : 'Unknown error' });
      }
    }
  );

  // ─── Staff Management (RBAC: OWNER only for mutations) ────────────────────

  router.get(
    '/stores/:storeId/staff',
    merchantOrStaffAuth,
    storeOwnership,
    requireRole('OWNER', 'MANAGER'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const roster = await staffService.listStaff(req.params.storeId);
        res.json({ success: true, ...roster });
      } catch (error) {
        res.status(400).json({ success: false, error: error instanceof Error ? error.message : 'Unknown error' });
      }
    }
  );

  router.post(
    '/stores/:storeId/staff/invite',
    merchantOrStaffAuth,
    storeOwnership,
    requireRole('OWNER'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const { name, phone, role = 'CASHIER' } = req.body;
        const result = await staffService.inviteStaff(req.params.storeId, { name, phone, role });
        res.status(201).json({ success: true, ...result });
      } catch (error: any) {
        res.status(error?.statusCode || 400).json({
          success: false,
          code: error?.code,
          error: error instanceof Error ? error.message : 'Unknown error',
        });
      }
    }
  );

  router.post('/staff/accept', async (req: Request, res: Response) => {
    try {
      const { inviteToken, phone } = req.body;
      const result = await staffService.acceptInvite(inviteToken, phone);
      res.json({ success: true, ...result });
    } catch (error: any) {
      res.status(error?.statusCode || 400).json({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  });

  router.patch(
    '/stores/:storeId/staff/:staffId/role',
    merchantOrStaffAuth,
    storeOwnership,
    requireRole('OWNER'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const staff = await staffService.updateStaffRole(
          req.params.storeId,
          req.params.staffId,
          req.body.role
        );
        res.json({ success: true, staff });
      } catch (error: any) {
        res.status(error?.statusCode || 400).json({
          success: false,
          error: error instanceof Error ? error.message : 'Unknown error',
        });
      }
    }
  );

  router.delete(
    '/stores/:storeId/staff/:staffId',
    merchantOrStaffAuth,
    storeOwnership,
    requireRole('OWNER'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const staff = await staffService.revokeStaff(req.params.storeId, req.params.staffId);
        res.json({ success: true, staff });
      } catch (error: any) {
        res.status(error?.statusCode || 400).json({
          success: false,
          error: error instanceof Error ? error.message : 'Unknown error',
        });
      }
    }
  );

  router.post(
    '/stores/:storeId/staff/:staffId/revoke',
    merchantOrStaffAuth,
    storeOwnership,
    requireRole('OWNER'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const staff = await staffService.revokeStaff(req.params.storeId, req.params.staffId);
        res.json({ success: true, staff });
      } catch (error: any) {
        res.status(error?.statusCode || 400).json({
          success: false,
          error: error instanceof Error ? error.message : 'Unknown error',
        });
      }
    }
  );

  // ─── Plans, Razorpay Subscriptions & Excel Ledger Export ──────────────────

  router.get('/plans', (_req: Request, res: Response) => {
    res.json({ success: true, plans: CANONICAL_PLANS });
  });

  router.get(
    '/stores/:storeId/subscription',
    merchantOrStaffAuth,
    storeOwnership,
    requireRole('OWNER'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const summary = await subscriptionService.getSubscriptionSummary(req.params.storeId);
        res.json({ success: true, ...summary });
      } catch (error) {
        res.status(400).json({ success: false, error: error instanceof Error ? error.message : 'Unknown error' });
      }
    }
  );

  router.post(
    '/stores/:storeId/subscription/checkout',
    merchantOrStaffAuth,
    storeOwnership,
    requireRole('OWNER'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const { planKey = 'merchant_pro' } = req.body;
        const checkout = await subscriptionService.createSubscriptionCheckout(req.params.storeId, planKey);
        res.status(201).json({ success: true, ...checkout });
      } catch (error: any) {
        res.status(error?.statusCode || 400).json({
          success: false,
          error: error instanceof Error ? error.message : 'Unknown error',
        });
      }
    }
  );

  router.post(
    '/stores/:storeId/subscription/verify',
    merchantOrStaffAuth,
    storeOwnership,
    requireRole('OWNER'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const subscription = await subscriptionService.verifySubscriptionPayment(
          req.params.storeId,
          req.body
        );
        res.json({ success: true, subscription });
      } catch (error: any) {
        res.status(error?.statusCode || 400).json({
          success: false,
          error: error instanceof Error ? error.message : 'Unknown error',
        });
      }
    }
  );

  router.post(
    '/stores/:storeId/subscription/cancel',
    merchantOrStaffAuth,
    storeOwnership,
    requireRole('OWNER'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const subscription = await subscriptionService.cancelSubscriptionAtPeriodEnd(req.params.storeId);
        res.json({ success: true, subscription });
      } catch (error: any) {
        res.status(error?.statusCode || 400).json({
          success: false,
          error: error instanceof Error ? error.message : 'Unknown error',
        });
      }
    }
  );

  router.get(
    '/stores/:storeId/ledger/export',
    merchantOrStaffAuth,
    storeOwnership,
    requireRole('OWNER', 'MANAGER'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const csv = await subscriptionService.exportStoreLedgerCsv(req.params.storeId);
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="dukaanmitra-ledger-${req.params.storeId}.csv"`
        );
        res.status(200).send(csv);
      } catch (error) {
        res.status(400).json({ success: false, error: error instanceof Error ? error.message : 'Unknown error' });
      }
    }
  );

  /** HMAC-SHA256 verified Razorpay Subscriptions webhook reconciliation */
  router.post('/webhooks/razorpay', async (req: AuthenticatedRequest, res: Response) => {
    try {
      const signature = req.headers['x-razorpay-signature'] as string | undefined;
      const rawBody = Buffer.isBuffer(req.rawBody)
        ? req.rawBody.toString('utf8')
        : typeof req.rawBody === 'string'
          ? req.rawBody
          : JSON.stringify(req.body);
      const result = await subscriptionService.reconcileWebhook(rawBody, signature);
      res.status(200).json({ success: true, ...result });
    } catch (error: any) {
      res.status(error?.statusCode || 400).json({
        success: false,
        error: error instanceof Error ? error.message : 'Webhook verification failed',
      });
    }
  });

  /** Idempotent batch catalog import (CSV / Excel parsed client-side into JSON batches). */
  router.post(
    '/stores/:storeId/inventory/bulk-import',
    merchantAuth,
    storeOwnership,
    async (req: Request, res: Response) => {
    try {
      const parsed = BulkImportRequestSchema.parse(req.body);
      const result = await inventory.bulkImportProducts(req.params.storeId, parsed.items, {
        overwriteStock: parsed.overwriteStock,
      });
      res.json({ success: true, ...result });
    } catch (error) {
      res.status(400).json({
        success: false,
        error: error instanceof Error ? error.message : 'Invalid bulk import payload',
      });
    }
  });

  // ─── Multi-modal capture entry points (app side) ──────────────────────────

  /** App uploads a photo/voice note -> MEDIA_RECEIVED -> OCR/Vision/Voice agents. */
  router.post(
    '/media',
    merchantAuth,
    requireBodyStoreOwnership(prisma, { required: false }),
    async (req: Request, res: Response) => {
      try {
        const { storeId, kind, url, mimeType } = req.body;
        await eventRouter.route({
          type: EventType.MEDIA_RECEIVED,
          source: EventSource.APP,
          payload: { storeId: storeId ?? req.merchant?.storeId, kind, url, mimeType },
        });
        res.status(202).json({ success: true, message: 'Media queued for processing' });
      } catch (error) {
        res.status(400).json({ success: false, error: error instanceof Error ? error.message : 'Unknown error' });
      }
    }
  );

  /** Merchant annotation on a media asset (label a box in a shelf photo etc.). */
  router.post('/stores/:storeId/annotations', merchantAuth, storeOwnership, async (req: Request, res: Response) => {
    try {
      const parsed = AnnotationCreateSchema.parse(req.body);
      const annotation = await prisma.annotation.create({
        data: {
          storeId: req.params.storeId,
          assetId: parsed.assetId,
          target: parsed.target,
          targetId: parsed.targetId,
          label: parsed.label,
          box: parsed.box as any,
          note: parsed.note,
          createdBy: 'MERCHANT' as never,
        },
      });
      res.status(201).json({ success: true, annotation });
    } catch (error) {
      res.status(400).json({ success: false, error: error instanceof Error ? error.message : 'Unknown error' });
    }
  });

  // ─── Store knowledge base ─────────────────────────────────────────────────

  router.post(
    '/knowledge',
    merchantAuth,
    requireBodyStoreOwnership(prisma, { required: true }),
    async (req: Request, res: Response) => {
      try {
        const event = KnowledgeCapturedSchema.parse({
          type: EventType.KNOWLEDGE_CAPTURED,
          source: EventSource.APP,
          payload: { source: 'MANUAL', ...req.body },
        });
        await eventRouter.route(event);
        res.status(202).json({ success: true, message: 'Knowledge capture queued' });
      } catch (error) {
        res.status(400).json({ success: false, error: error instanceof Error ? error.message : 'Unknown error' });
      }
    }
  );

  router.get('/stores/:storeId/knowledge', merchantAuth, storeOwnership, async (req: Request, res: Response) => {
    try {
      const docs = await prisma.knowledgeDoc.findMany({
        where: { storeId: req.params.storeId },
        orderBy: { createdAt: 'desc' },
      });
      res.json({ success: true, docs });
    } catch (error) {
      res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'Unknown error' });
    }
  });

  router.get('/v1/health', async (_req: Request, res: Response) => {
    const aiPort = process.env.AI_BRAIN_PORT || '8000';
    const aiServicesUrl = (process.env.AI_SERVICES_URL || `http://127.0.0.1:${aiPort}`).replace(/\/+$/, '');
    const timestamp = new Date().toISOString();

    try {
      const response = await axios.get(`${aiServicesUrl}/api/v1/health`, { timeout: 3000 });
      if (response.status >= 200 && response.status < 300) {
        return res.status(200).json({
          status: 'healthy',
          service: 'dukaanmitra-enterprise',
          coreEngine: 'ok',
          aiServices: response.data?.status || 'healthy',
          timestamp,
        });
      }
      return res.status(503).json({
        status: 'degraded',
        service: 'dukaanmitra-enterprise',
        coreEngine: 'ok',
        aiServices: 'unhealthy',
        timestamp,
      });
    } catch (error) {
      return res.status(503).json({
        status: 'degraded',
        service: 'dukaanmitra-enterprise',
        coreEngine: 'ok',
        aiServices: 'unavailable',
        error: error instanceof Error ? error.message : 'FastAPI health check failed',
        timestamp,
      });
    }
  });

  return router;
}
