import { Router, Request, Response } from 'express';
import { PrismaClient } from '@prisma/client';
import { EventRouter } from '../../core/events/event-router';
import { InventoryService } from '../../core/services/inventory.service';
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

export function createAppRoutes(eventRouter: EventRouter, prisma: PrismaClient): Router {
  const router = Router();
  const inventory = new InventoryService(prisma);
  const quotaService = new QuotaService(prisma);
  const staffService = new StaffService(prisma, eventRouter);
  const subscriptionService = new SubscriptionService(prisma);

  // Attach verified RBAC actor context on all API routes
  router.use(createActorMiddleware(prisma));

  router.post(
    '/sales',
    requireRole('OWNER', 'MANAGER', 'CASHIER'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const eventData = SaleAddSchema.parse({
          type: EventType.SALE_ADD,
          source: EventSource.APP,
          payload: req.body,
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

  /** List pre-generated business templates (kirana, pharmacy, salon, ...). */
  router.get('/templates', (_req: Request, res: Response) => {
    res.json({ success: true, templates: listTemplates() });
  });

  router.get('/templates/:key', (req: Request, res: Response) => {
    const template = getTemplate(req.params.key);
    if (!template) return res.status(404).json({ success: false, error: 'Unknown template' });
    res.json({ success: true, template });
  });

  /** Start onboarding — phone verified like UPI login; optional template pick. */
  router.post('/onboard', async (req: Request, res: Response) => {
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

  // ─── Inventory: pre-generated + fully editable via API or any AI channel ──

  router.get(
    '/stores/:storeId/inventory',
    requireRole('OWNER', 'MANAGER', 'CASHIER', 'VIEWER'),
    async (req: AuthenticatedRequest, res: Response) => {
      const role = req.actor?.role || 'OWNER';
      const snapshot = await inventory.stockSnapshot(req.params.storeId);
      const sanitized = snapshot.map((item) => stripSensitiveProductFields(item as any, role));
      res.json({ success: true, inventory: sanitized });
    }
  );

  router.get(
    '/stores/:storeId/low-stock',
    requireRole('OWNER', 'MANAGER', 'CASHIER', 'VIEWER'),
    async (req: AuthenticatedRequest, res: Response) => {
      const role = req.actor?.role || 'OWNER';
      const items = await inventory.lowStockProducts(req.params.storeId);
      const sanitized = items.map((item) => stripSensitiveProductFields(item as any, role));
      res.json({ success: true, items: sanitized });
    }
  );

  /** Profit & margin analytics — blocked for CASHIER and VIEWER (HTTP 403). */
  router.get(
    '/stores/:storeId/analytics/margins',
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

  /** Direct product edit (app UI) — restricted to OWNER and MANAGER. */
  router.patch(
    '/products/:id',
    requireRole('OWNER', 'MANAGER'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const product = await inventory.editProduct(req.params.id, req.body);
        res.json({ success: true, product });
      } catch (error) {
        res.status(400).json({ success: false, error: error instanceof Error ? error.message : 'Unknown error' });
      }
    }
  );

  router.post(
    '/products/:id/archive',
    requireRole('OWNER', 'MANAGER'),
    async (req: AuthenticatedRequest, res: Response) => {
      await inventory.archiveProduct(req.params.id);
      res.json({ success: true });
    }
  );

  /** Re-seed / extend catalog from a template (idempotent per SKU). */
  router.post(
    '/stores/:storeId/seed',
    requireRole('OWNER', 'MANAGER'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const result = await inventory.seedFromTemplate(req.params.storeId, req.body.templateKey);
        res.json({ success: true, ...result });
      } catch (error) {
        res.status(400).json({ success: false, error: error instanceof Error ? error.message : 'Unknown error' });
      }
    }
  );

  // ─── Staff Management (RBAC: OWNER only for mutations) ────────────────────

  router.get(
    '/stores/:storeId/staff',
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
      const rawBody = req.rawBody ?? JSON.stringify(req.body);
      const result = await subscriptionService.reconcileWebhook(rawBody, signature);
      res.status(200).json({ success: true, ...result });
    } catch (error: any) {
      res.status(error?.statusCode || 400).json({
        success: false,
        error: error instanceof Error ? error.message : 'Webhook verification failed',
      });
    }
  });

  // ─── Multi-modal capture entry points (app side) ──────────────────────────

  /** App uploads a photo/voice note -> MEDIA_RECEIVED -> OCR/Vision/Voice agents. */
  router.post('/media', async (req: Request, res: Response) => {
    try {
      const { storeId, kind, url, mimeType } = req.body;
      await eventRouter.route({
        type: EventType.MEDIA_RECEIVED,
        source: EventSource.APP,
        payload: { storeId, kind, url, mimeType },
      });
      res.status(202).json({ success: true, message: 'Media queued for processing' });
    } catch (error) {
      res.status(400).json({ success: false, error: error instanceof Error ? error.message : 'Unknown error' });
    }
  });

  /** Merchant annotation on a media asset (label a box in a shelf photo etc.). */
  router.post('/stores/:storeId/annotations', async (req: Request, res: Response) => {
    try {
      const { assetId, label, box, note, target = 'MEDIA', targetId } = req.body;
      const annotation = await prisma.annotation.create({
        data: { storeId: req.params.storeId, assetId, target, targetId, label, box, note, createdBy: 'MERCHANT' as never },
      });
      res.status(201).json({ success: true, annotation });
    } catch (error) {
      res.status(400).json({ success: false, error: error instanceof Error ? error.message : 'Unknown error' });
    }
  });

  // ─── Store knowledge base ─────────────────────────────────────────────────

  router.post('/knowledge', async (req: Request, res: Response) => {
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
  });

  router.get('/stores/:storeId/knowledge', async (req: Request, res: Response) => {
    const docs = await prisma.knowledgeDoc.findMany({
      where: { storeId: req.params.storeId },
      orderBy: { createdAt: 'desc' },
    });
    res.json({ success: true, docs });
  });

  router.get('/health', (req: Request, res: Response) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  return router;
}
