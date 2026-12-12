import { Router, Request, Response, NextFunction, RequestHandler } from 'express';
import axios from 'axios';
import { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { evaluateAuthorization, type RbacPermission } from '@dukaanmitra/rbac-contract';
import { EventRouter } from '../../core/events/event-router';
import { InventoryService, BulkImportRequestSchema, StrictProductEditSchema } from '../../core/services/inventory.service';
import { listTemplates, getTemplate } from '../../core/templates/business-templates';
import {
  EventType, EventSource, SaleAddSchema, InventoryIntentSchema, OnboardStartSchema, KnowledgeCapturedSchema,
} from '../../core/events/types';
import {
  requirePermission,
  requireRoles,
  requireTenantAccess,
  createAdminClaimsSyncHandler,
  type AuthenticatedRequest,
  type ClaimsSyncFn,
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

export function createAppRoutes(
  eventRouter: EventRouter,
  prisma: PrismaClient,
  options?: { claimsSyncFn?: ClaimsSyncFn }
): Router {
  const router = Router();
  const inventory = new InventoryService(prisma);
  const merchantAuth = requireMerchantAuth();
  const storeOwnership = requireStoreOwnership(prisma, 'storeId');

  // Supports both Firebase 5-tier RBAC tokens (req.auth via authenticateFirebaseToken)
  // and HS256 merchant JWTs (req.merchant via requireMerchantAuth), failing closed on both.
  const authGuard: RequestHandler = (req: Request, res: Response, next: NextFunction) => {
    if ((req as AuthenticatedRequest).auth) {
      return next();
    }
    return merchantAuth(req, res, next);
  };

  const permissionGuard = (permission: RbacPermission): RequestHandler => {
    const rbacGuard = requirePermission(permission);
    return (req: Request, res: Response, next: NextFunction) => {
      if ((req as AuthenticatedRequest).auth) {
        return rbacGuard(req, res, next);
      }
      return next();
    };
  };

  const storeParamGuard: RequestHandler = (req: Request, res: Response, next: NextFunction) => {
    if ((req as AuthenticatedRequest).auth) {
      return requireTenantAccess((r) => r.params.storeId)(req, res, next);
    }
    return storeOwnership(req, res, next);
  };

  const bodyStoreGuard = (required: boolean): RequestHandler => {
    const bodyOwnership = requireBodyStoreOwnership(prisma, { required });
    const rbacTenant = requireTenantAccess(
      (r) => r.body?.storeId || r.body?.shopId || r.auth?.shop_id
    );
    return (req: Request, res: Response, next: NextFunction) => {
      if ((req as AuthenticatedRequest).auth) {
        return rbacTenant(req, res, next);
      }
      return bodyOwnership(req, res, next);
    };
  };

  const verifyProductStoreAccess = async (
    req: Request,
    storeId: string
  ): Promise<boolean> => {
    const rbacAuth = (req as AuthenticatedRequest).auth;
    if (rbacAuth) {
      return evaluateAuthorization(rbacAuth, { shopId: storeId }).allowed;
    }
    return verifyStoreOwnership(req.merchant, storeId, prisma);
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
    authGuard,
    permissionGuard('orders:write'),
    bodyStoreGuard(false),
    async (req: Request, res: Response) => {
      try {
        const eventData = SaleAddSchema.parse({
          type: EventType.SALE_ADD,
          source: EventSource.APP,
          payload: {
            ...req.body,
            storeId: req.body?.storeId ?? req.merchant?.storeId ?? (req as AuthenticatedRequest).auth?.shop_id,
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
  router.post('/onboard', authGuard, async (req: Request, res: Response) => {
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
    authGuard,
    permissionGuard('inventory:read'),
    storeParamGuard,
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
    authGuard,
    permissionGuard('inventory:read'),
    storeParamGuard,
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
    authGuard,
    permissionGuard('inventory:write'),
    bodyStoreGuard(true),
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
    authGuard,
    permissionGuard('inventory:write'),
    async (req: Request, res: Response) => {
      try {
        const existing = await prisma.product.findUnique({
          where: { id: req.params.id },
          select: { id: true, storeId: true },
        });
        if (!existing) {
          return res.status(404).json({ success: false, error: 'Product not found' });
        }

        const ownsStore = await verifyProductStoreAccess(req, existing.storeId);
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
    authGuard,
    permissionGuard('inventory:write'),
    async (req: Request, res: Response) => {
      try {
        const existing = await prisma.product.findUnique({
          where: { id: req.params.id },
          select: { id: true, storeId: true },
        });
        if (!existing) {
          return res.status(404).json({ success: false, error: 'Product not found' });
        }

        const ownsStore = await verifyProductStoreAccess(req, existing.storeId);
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
    authGuard,
    permissionGuard('inventory:write'),
    storeParamGuard,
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
    authGuard,
    bodyStoreGuard(false),
    async (req: Request, res: Response) => {
      try {
        const { storeId, kind, url, mimeType } = req.body;
        await eventRouter.route({
          type: EventType.MEDIA_RECEIVED,
          source: EventSource.APP,
          payload: {
            storeId: storeId ?? req.merchant?.storeId ?? (req as AuthenticatedRequest).auth?.shop_id,
            kind,
            url,
            mimeType,
          },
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
    authGuard,
    storeParamGuard,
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
    authGuard,
    permissionGuard('knowledge:write'),
    bodyStoreGuard(true),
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
    authGuard,
    permissionGuard('knowledge:read'),
    storeParamGuard,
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

  // ─── Admin Provisioning: Synchronize Firebase Custom Claims with users/{uid} ─
  router.post(
    '/admin/users/:uid/claims',
    requireRoles(['super_admin']),
    createAdminClaimsSyncHandler(options?.claimsSyncFn)
  );

  router.get(
    '/finance/:storeId/ledger',
    requirePermission('finance:read'),
    requireTenantAccess((req) => req.params.storeId),
    (_req: Request, res: Response) => {
      res.json({ success: true, scope: 'finance' });
    }
  );

  router.post(
    '/delivery/:storeId/dispatch',
    requirePermission('delivery:write'),
    requireTenantAccess((req) => req.params.storeId),
    (_req: Request, res: Response) => {
      res.json({ success: true, scope: 'delivery' });
    }
  );

  router.get('/v1/health', unifiedHealthHandler);

  return router;
}

export async function unifiedHealthHandler(_req: Request, res: Response) {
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
}
