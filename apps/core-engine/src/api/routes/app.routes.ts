import { Router, Request, Response, RequestHandler } from 'express';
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
  AuthMiddlewareOptions,
  createAuthMiddleware,
  createStoreAccessMiddleware,
  isAuthorizedForStore,
} from '../middleware/auth.middleware';

export const ProductEditSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  category: z.string().max(100).optional(),
  unit: z.string().max(40).optional(),
  costPrice: z.number().finite().nonnegative().optional(),
  sellPrice: z.number().finite().nonnegative().optional(),
  taxRate: z.number().finite().min(0).max(100).optional(),
  lowStockAlert: z.number().finite().nonnegative().optional(),
  barcode: z.string().max(100).optional(),
  imageUrl: z.string().url().optional(),
  isActive: z.boolean().optional(),
  metadata: z.record(z.unknown()).optional(),
}).strict();

export function createAppRoutes(
  eventRouter: EventRouter,
  prisma: PrismaClient,
  authOptions?: AuthMiddlewareOptions | RequestHandler
): Router {
  const router = Router();
  const inventory = new InventoryService(prisma);
  const requireAuth: RequestHandler = typeof authOptions === 'function'
    ? authOptions
    : createAuthMiddleware(authOptions);
  const verifyStoreParam = createStoreAccessMiddleware(prisma, { requireStoreId: true });
  const verifyOptionalStoreBody = createStoreAccessMiddleware(prisma, { requireStoreId: false });

  // ─── Public routes (templates & health) ───────────────────────────────────

  /** List pre-generated business templates (kirana, pharmacy, salon, ...). */
  router.get('/templates', (_req: Request, res: Response) => {
    res.json({ success: true, templates: listTemplates() });
  });

  router.get('/templates/:key', (req: Request, res: Response) => {
    const template = getTemplate(req.params.key);
    if (!template) return res.status(404).json({ success: false, error: 'Unknown template' });
    res.json({ success: true, template });
  });

  router.get('/health', (_req: Request, res: Response) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  // ─── Authenticated tenant routes ──────────────────────────────────────────

  router.post('/sales', requireAuth, verifyOptionalStoreBody, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const eventData = SaleAddSchema.parse({
        type: EventType.SALE_ADD,
        source: EventSource.APP,
        payload: {
          ...req.body,
          storeId: req.body?.storeId ?? req.auth?.storeId,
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
  });

  /** Start onboarding — phone verified like UPI login; optional template pick. */
  router.post('/onboard', requireAuth, verifyOptionalStoreBody, async (req: Request, res: Response) => {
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

  router.get('/stores/:storeId/inventory', requireAuth, verifyStoreParam, async (req: Request, res: Response) => {
    const snapshot = await inventory.stockSnapshot(req.params.storeId);
    res.json({ success: true, inventory: snapshot });
  });

  router.get('/stores/:storeId/low-stock', requireAuth, verifyStoreParam, async (req: Request, res: Response) => {
    const items = await inventory.lowStockProducts(req.params.storeId);
    res.json({ success: true, items });
  });

  /** Emit a structured inventory intent (ADD/EDIT/STOCK_IN/STOCK_OUT/...). */
  router.post('/inventory/intent', requireAuth, verifyOptionalStoreBody, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const targetStoreId = req.body?.storeId ?? req.auth?.storeId;
      if (targetStoreId && !(await isAuthorizedForStore(prisma, req.auth!, targetStoreId))) {
        return res.status(403).json({ success: false, error: 'Forbidden: not authorized for this store' });
      }
      const event = InventoryIntentSchema.parse({
        type: EventType.INVENTORY_INTENT,
        source: EventSource.APP,
        payload: { source: 'APP', confidence: 1, ...req.body, storeId: targetStoreId },
      });
      await eventRouter.route(event);
      res.status(202).json({ success: true, message: 'Inventory intent queued' });
    } catch (error) {
      res.status(400).json({ success: false, error: error instanceof Error ? error.message : 'Unknown error' });
    }
  });

  /** Direct product edit (app UI) — strict Zod allowlist + store-scoped update. */
  router.patch('/products/:id', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const parsed = ProductEditSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          success: false,
          error: 'Invalid product edit payload',
          details: parsed.error.flatten(),
        });
      }

      const requestedStoreId =
        (typeof req.query?.storeId === 'string' && req.query.storeId.trim()) ||
        req.auth?.storeId ||
        '';
      if (!requestedStoreId || !(await isAuthorizedForStore(prisma, req.auth!, requestedStoreId))) {
        return res.status(403).json({ success: false, error: 'Forbidden: not authorized for this store' });
      }

      const product = await inventory.editProduct(req.params.id, requestedStoreId, parsed.data);
      res.json({ success: true, product });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      if (message === 'Product not found in store') {
        return res.status(404).json({ success: false, error: message });
      }
      res.status(400).json({ success: false, error: message });
    }
  });

  router.post('/products/:id/archive', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const requestedStoreId =
        (typeof req.query?.storeId === 'string' && req.query.storeId.trim()) ||
        (typeof req.body?.storeId === 'string' && req.body.storeId.trim()) ||
        req.auth?.storeId ||
        '';
      if (!requestedStoreId || !(await isAuthorizedForStore(prisma, req.auth!, requestedStoreId))) {
        return res.status(403).json({ success: false, error: 'Forbidden: not authorized for this store' });
      }

      await inventory.archiveProduct(req.params.id, requestedStoreId);
      res.json({ success: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      if (message === 'Product not found in store') {
        return res.status(404).json({ success: false, error: message });
      }
      res.status(400).json({ success: false, error: message });
    }
  });

  /** Re-seed / extend catalog from a template (idempotent per SKU). */
  router.post('/stores/:storeId/seed', requireAuth, verifyStoreParam, async (req: Request, res: Response) => {
    try {
      const result = await inventory.seedFromTemplate(req.params.storeId, req.body.templateKey);
      res.json({ success: true, ...result });
    } catch (error) {
      res.status(400).json({ success: false, error: error instanceof Error ? error.message : 'Unknown error' });
    }
  });

  // ─── Multi-modal capture entry points (app side) ──────────────────────────

  /** App uploads a photo/voice note -> MEDIA_RECEIVED -> OCR/Vision/Voice agents. */
  router.post('/media', requireAuth, verifyOptionalStoreBody, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { storeId = req.auth?.storeId, kind, url, mimeType } = req.body;
      if (storeId && !(await isAuthorizedForStore(prisma, req.auth!, storeId))) {
        return res.status(403).json({ success: false, error: 'Forbidden: not authorized for this store' });
      }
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
  router.post('/stores/:storeId/annotations', requireAuth, verifyStoreParam, async (req: Request, res: Response) => {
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

  router.post('/knowledge', requireAuth, verifyOptionalStoreBody, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const targetStoreId = req.body?.storeId ?? req.auth?.storeId;
      if (targetStoreId && !(await isAuthorizedForStore(prisma, req.auth!, targetStoreId))) {
        return res.status(403).json({ success: false, error: 'Forbidden: not authorized for this store' });
      }
      const event = KnowledgeCapturedSchema.parse({
        type: EventType.KNOWLEDGE_CAPTURED,
        source: EventSource.APP,
        payload: { source: 'MANUAL', ...req.body, storeId: targetStoreId },
      });
      await eventRouter.route(event);
      res.status(202).json({ success: true, message: 'Knowledge capture queued' });
    } catch (error) {
      res.status(400).json({ success: false, error: error instanceof Error ? error.message : 'Unknown error' });
    }
  });

  router.get('/stores/:storeId/knowledge', requireAuth, verifyStoreParam, async (req: Request, res: Response) => {
    const docs = await prisma.knowledgeDoc.findMany({
      where: { storeId: req.params.storeId },
      orderBy: { createdAt: 'desc' },
    });
    res.json({ success: true, docs });
  });

  return router;
}
