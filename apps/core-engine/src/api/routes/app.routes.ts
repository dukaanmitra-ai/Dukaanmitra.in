import { Router, Request, Response } from 'express';
import axios from 'axios';
import { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { EventRouter } from '../../core/events/event-router';
import { InventoryService, BulkImportRequestSchema, StrictProductEditSchema } from '../../core/services/inventory.service';
import { listTemplates, getTemplate } from '../../core/templates/business-templates';
import {
  EventType, EventSource, SaleAddSchema, InventoryIntentSchema, OnboardStartSchema, KnowledgeCapturedSchema,
} from '../../core/events/types';
import {
  createAuthMiddleware,
  requireRoles,
  requireStoreAccess,
  type TokenVerifier,
} from '../middleware/auth.middleware';

const AnnotationCreateSchema = z.object({
  assetId: z.string().min(1).optional(),
  label: z.string().min(1).max(200),
  box: z.record(z.unknown()).optional(),
  note: z.string().max(1000).optional(),
  target: z.enum(['MEDIA', 'PRODUCT', 'KNOWLEDGE_DOC']).default('MEDIA'),
  targetId: z.string().min(1).optional(),
});

export interface AppRoutesOptions {
  verifyToken?: TokenVerifier;
}

export function createAppRoutes(
  eventRouter: EventRouter,
  prisma: PrismaClient,
  options: AppRoutesOptions = {}
): Router {
  const router = Router();
  const inventory = new InventoryService(prisma);
  const requireAuth = createAuthMiddleware({ verifyToken: options.verifyToken });

  const resolveProductStoreId = async (req: Request): Promise<string | null> => {
    const product = await prisma.product.findUnique({
      where: { id: req.params.id },
      select: { storeId: true },
    });
    return product?.storeId ?? null;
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

  // ─── Authenticated merchant & RBAC routes ─────────────────────────────────

  router.post(
    '/sales',
    requireAuth,
    requireRoles('super_admin', 'client'),
    requireStoreAccess((req) => req.body?.storeId ?? req.auth?.shopId),
    async (req: Request, res: Response) => {
      try {
        const eventData = SaleAddSchema.parse({
          type: EventType.SALE_ADD,
          source: EventSource.APP,
          payload: {
            ...req.body,
            storeId: req.body?.storeId ?? req.auth?.shopId,
          },
        });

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
  router.post(
    '/onboard',
    requireAuth,
    requireRoles('super_admin', 'sales_rep', 'client'),
    async (req: Request, res: Response) => {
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
    }
  );

  // ─── Inventory: pre-generated + fully editable via API or any AI channel ──

  router.get(
    '/stores/:storeId/inventory',
    requireAuth,
    requireRoles('super_admin', 'sales_rep', 'delivery_lead', 'finance', 'client'),
    requireStoreAccess((req) => req.params.storeId),
    async (req: Request, res: Response) => {
      try {
        const snapshot = await inventory.stockSnapshot(req.params.storeId);
        res.json({ success: true, inventory: snapshot });
      } catch (error) {
        res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'Unknown error' });
      }
    }
  );

  router.get(
    '/stores/:storeId/low-stock',
    requireAuth,
    requireRoles('super_admin', 'sales_rep', 'delivery_lead', 'finance', 'client'),
    requireStoreAccess((req) => req.params.storeId),
    async (req: Request, res: Response) => {
      try {
        const items = await inventory.lowStockProducts(req.params.storeId);
        res.json({ success: true, items });
      } catch (error) {
        res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'Unknown error' });
      }
    }
  );

  /** Emit a structured inventory intent (ADD/EDIT/STOCK_IN/STOCK_OUT/...). */
  router.post(
    '/inventory/intent',
    requireAuth,
    requireRoles('super_admin', 'client'),
    requireStoreAccess((req) => req.body?.storeId),
    async (req: Request, res: Response) => {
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

  /** Direct product edit (app UI) with strict allowlist & store ownership check. */
  router.patch(
    '/products/:id',
    requireAuth,
    requireRoles('super_admin', 'client'),
    requireStoreAccess(resolveProductStoreId),
    async (req: Request, res: Response) => {
      try {
        const existing = await prisma.product.findUnique({
          where: { id: req.params.id },
          select: { id: true, storeId: true },
        });
        if (!existing) {
          return res.status(404).json({ success: false, error: 'Product not found' });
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
    requireAuth,
    requireRoles('super_admin', 'client'),
    requireStoreAccess(resolveProductStoreId),
    async (req: Request, res: Response) => {
      try {
        const existing = await prisma.product.findUnique({
          where: { id: req.params.id },
          select: { id: true, storeId: true },
        });
        if (!existing) {
          return res.status(404).json({ success: false, error: 'Product not found' });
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
    requireAuth,
    requireRoles('super_admin', 'sales_rep', 'client'),
    requireStoreAccess((req) => req.params.storeId),
    async (req: Request, res: Response) => {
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

  /** Idempotent batch catalog import (CSV / Excel parsed client-side into JSON batches). */
  router.post(
    '/stores/:storeId/inventory/bulk-import',
    requireAuth,
    requireRoles('super_admin', 'client'),
    requireStoreAccess((req) => req.params.storeId),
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
    requireAuth,
    requireRoles('super_admin', 'client'),
    requireStoreAccess((req) => req.body?.storeId ?? req.auth?.shopId),
    async (req: Request, res: Response) => {
      try {
        const { storeId, kind, url, mimeType } = req.body;
        await eventRouter.route({
          type: EventType.MEDIA_RECEIVED,
          source: EventSource.APP,
          payload: { storeId: storeId ?? req.auth?.shopId, kind, url, mimeType },
        });
        res.status(202).json({ success: true, message: 'Media queued for processing' });
      } catch (error) {
        res.status(400).json({ success: false, error: error instanceof Error ? error.message : 'Unknown error' });
      }
    }
  );

  /** Merchant annotation on a media asset (label a box in a shelf photo etc.). */
  router.post(
    '/stores/:storeId/annotations',
    requireAuth,
    requireRoles('super_admin', 'client'),
    requireStoreAccess((req) => req.params.storeId),
    async (req: Request, res: Response) => {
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
    }
  );

  // ─── Store knowledge base ─────────────────────────────────────────────────

  router.post(
    '/knowledge',
    requireAuth,
    requireRoles('super_admin', 'client'),
    requireStoreAccess((req) => req.body?.storeId),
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

  router.get(
    '/stores/:storeId/knowledge',
    requireAuth,
    requireRoles('super_admin', 'sales_rep', 'delivery_lead', 'finance', 'client'),
    requireStoreAccess((req) => req.params.storeId),
    async (req: Request, res: Response) => {
      try {
        const docs = await prisma.knowledgeDoc.findMany({
          where: { storeId: req.params.storeId },
          orderBy: { createdAt: 'desc' },
        });
        res.json({ success: true, docs });
      } catch (error) {
        res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'Unknown error' });
      }
    }
  );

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
