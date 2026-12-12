import { Router, Request, Response } from 'express';
import axios from 'axios';
import { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { EventRouter } from '../../core/events/event-router';
import { InventoryService } from '../../core/services/inventory.service';
import { listTemplates, getTemplate } from '../../core/templates/business-templates';
import {
  EventType, EventSource, SaleAddSchema, InventoryIntentSchema, OnboardStartSchema, KnowledgeCapturedSchema,
} from '../../core/events/types';
import {
  AuthenticatedRequest,
  requireAuth,
  requireRoles,
  requireTenantMatch,
} from '../middleware/auth.middleware';

const ProductPatchSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  category: z.string().max(120).optional(),
  unit: z.string().max(40).optional(),
  costPrice: z.number().nonnegative().optional(),
  sellPrice: z.number().nonnegative().optional(),
  taxRate: z.number().min(0).max(100).optional(),
  lowStockAlert: z.number().nonnegative().optional(),
  barcode: z.string().max(120).optional(),
  imageUrl: z.string().max(500).optional(),
  isActive: z.boolean().optional(),
  metadata: z.record(z.unknown()).optional(),
}).strict();

export function createAppRoutes(eventRouter: EventRouter, prisma: PrismaClient): Router {
  const router = Router();
  const inventory = new InventoryService(prisma);

  // ─── Public Health & Template Catalog Reads ───────────────────────────────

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

  // ─── Authenticated Routes ─────────────────────────────────────────────────

  router.post(
    '/sales',
    requireAuth,
    requireRoles('owner', 'manager', 'staff', 'admin'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const bodyStoreId = req.body?.storeId;
        if (bodyStoreId && req.auth!.role !== 'admin' && bodyStoreId !== req.auth!.tenantId) {
          return res.status(403).json({ success: false, error: 'Cross-tenant access denied' });
        }
        const eventData = SaleAddSchema.parse({
          type: EventType.SALE_ADD,
          source: EventSource.APP,
          payload: { ...req.body, storeId: bodyStoreId || req.auth!.tenantId },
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

  /** Start onboarding — phone verified like UPI login; optional template pick. */
  router.post(
    '/onboard',
    requireAuth,
    requireRoles('owner', 'manager', 'admin'),
    async (req: AuthenticatedRequest, res: Response) => {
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
    requireTenantMatch((req) => req.params.storeId),
    async (req: AuthenticatedRequest, res: Response) => {
      const snapshot = await inventory.stockSnapshot(req.params.storeId);
      res.json({ success: true, inventory: snapshot });
    }
  );

  router.get(
    '/stores/:storeId/low-stock',
    requireAuth,
    requireTenantMatch((req) => req.params.storeId),
    async (req: AuthenticatedRequest, res: Response) => {
      const items = await inventory.lowStockProducts(req.params.storeId);
      res.json({ success: true, items });
    }
  );

  /** Emit a structured inventory intent (ADD/EDIT/STOCK_IN/STOCK_OUT/...). */
  router.post(
    '/inventory/intent',
    requireAuth,
    requireRoles('owner', 'manager', 'staff', 'admin'),
    requireTenantMatch((req) => req.body?.storeId || req.auth?.tenantId),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const event = InventoryIntentSchema.parse({
          type: EventType.INVENTORY_INTENT,
          source: EventSource.APP,
          payload: { source: 'APP', confidence: 1, ...req.body, storeId: req.body?.storeId || req.auth!.tenantId },
        });
        await eventRouter.route(event);
        res.status(202).json({ success: true, message: 'Inventory intent queued' });
      } catch (error) {
        res.status(400).json({ success: false, error: error instanceof Error ? error.message : 'Unknown error' });
      }
    }
  );

  /** Direct product edit (app UI) with strict allowlist schema and storeId ownership check. */
  router.patch(
    '/products/:id',
    requireAuth,
    requireRoles('owner', 'manager', 'staff', 'admin'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const allowedPatch = ProductPatchSchema.parse(req.body);
        const product = await inventory.editProduct(req.params.id, req.auth!.tenantId, allowedPatch);
        res.json({ success: true, product });
      } catch (error: any) {
        const status = error?.statusCode === 403 ? 403 : error?.statusCode === 404 ? 404 : 400;
        res.status(status).json({ success: false, error: error instanceof Error ? error.message : 'Unknown error' });
      }
    }
  );

  router.post(
    '/products/:id/archive',
    requireAuth,
    requireRoles('owner', 'manager', 'admin'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        await inventory.archiveProduct(req.params.id, req.auth!.tenantId);
        res.json({ success: true });
      } catch (error: any) {
        const status = error?.statusCode === 403 ? 403 : error?.statusCode === 404 ? 404 : 400;
        res.status(status).json({ success: false, error: error instanceof Error ? error.message : 'Unknown error' });
      }
    }
  );

  /** Re-seed / extend catalog from a template (idempotent per SKU). */
  router.post(
    '/stores/:storeId/seed',
    requireAuth,
    requireRoles('owner', 'manager', 'admin'),
    requireTenantMatch((req) => req.params.storeId),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const result = await inventory.seedFromTemplate(req.params.storeId, req.body.templateKey);
        res.json({ success: true, ...result });
      } catch (error) {
        res.status(400).json({ success: false, error: error instanceof Error ? error.message : 'Unknown error' });
      }
    }
  );

  // ─── Multi-modal capture entry points (app side) ──────────────────────────

  /** App uploads a photo/voice note -> MEDIA_RECEIVED -> OCR/Vision/Voice agents. */
  router.post(
    '/media',
    requireAuth,
    requireRoles('owner', 'manager', 'staff', 'admin'),
    requireTenantMatch((req) => req.body?.storeId || req.auth?.tenantId),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const { kind, url, mimeType } = req.body;
        const storeId = req.body?.storeId || req.auth!.tenantId;
        await eventRouter.route({
          type: EventType.MEDIA_RECEIVED,
          source: EventSource.APP,
          payload: { storeId, kind, url, mimeType },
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
    requireRoles('owner', 'manager', 'staff', 'admin'),
    requireTenantMatch((req) => req.params.storeId),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const { assetId, label, box, note, target = 'MEDIA', targetId } = req.body;
        const annotation = await prisma.annotation.create({
          data: { storeId: req.params.storeId, assetId, target, targetId, label, box, note, createdBy: 'MERCHANT' as never },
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
    requireRoles('owner', 'manager', 'admin'),
    requireTenantMatch((req) => req.body?.storeId || req.auth?.tenantId),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const event = KnowledgeCapturedSchema.parse({
          type: EventType.KNOWLEDGE_CAPTURED,
          source: EventSource.APP,
          payload: { source: 'MANUAL', ...req.body, storeId: req.body?.storeId || req.auth!.tenantId },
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
    requireTenantMatch((req) => req.params.storeId),
    async (req: AuthenticatedRequest, res: Response) => {
      const docs = await prisma.knowledgeDoc.findMany({
        where: { storeId: req.params.storeId },
        orderBy: { createdAt: 'desc' },
      });
      res.json({ success: true, docs });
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
