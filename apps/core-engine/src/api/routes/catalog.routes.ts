import { Router, Request, Response, NextFunction } from 'express';
import { ZodError } from 'zod';
import { CatalogActor, CatalogService } from '../../core/services/catalog.service';
import {
  UpdateBrandCopyRequestSchema,
  UpdatePlansRequestSchema,
} from '../../core/catalog/catalog.schema';

interface AuthenticatedRequest extends Request {
  catalogActor?: CatalogActor;
}

function requireSuperAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const roleHeader = String(req.headers['x-admin-role'] || '').toLowerCase();
  const authHeader = String(req.headers.authorization || '');
  const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const configuredSecret = process.env.CATALOG_ADMIN_SECRET;

  if (roleHeader !== 'superadmin') {
    return res.status(403).json({
      success: false,
      error: 'Forbidden: superadmin role is required for catalog writes',
    });
  }

  if (configuredSecret) {
    if (!bearerToken || bearerToken !== configuredSecret) {
      return res.status(401).json({
        success: false,
        error: 'Unauthorized: invalid superadmin credentials',
      });
    }
  } else if (!bearerToken) {
    return res.status(401).json({
      success: false,
      error: 'Unauthorized: Authorization Bearer token is required',
    });
  }

  req.catalogActor = {
    id: String(req.headers['x-admin-id'] || 'superadmin'),
    email: req.headers['x-admin-email'] ? String(req.headers['x-admin-email']) : undefined,
    role: 'superadmin',
  };
  return next();
}

export function createCatalogRoutes(catalogService: CatalogService): Router {
  const router = Router();

  // Allow cross-origin reads/writes from web storefronts
  router.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, PUT, POST, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, If-None-Match, X-Admin-Role, X-Admin-Id, X-Admin-Email'
    );
    res.setHeader('Access-Control-Expose-Headers', 'ETag, Cache-Control');
    if (req.method === 'OPTIONS') {
      return res.status(204).end();
    }
    return next();
  });

  // ─── Public Read Endpoints (Versioned + ETag Caching) ───────────────────

  router.get('/plans', async (req: Request, res: Response) => {
    try {
      const envelope = await catalogService.getPlans();
      res.setHeader('ETag', envelope.etag);
      res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');

      if (req.headers['if-none-match'] === envelope.etag) {
        return res.status(304).end();
      }
      return res.json({ success: true, ...envelope });
    } catch (error) {
      return res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to load plans catalog',
      });
    }
  });

  /** Authoritative single-plan lookup used by checkout routes (no-store). */
  router.get('/plans/:planId', async (req: Request, res: Response) => {
    try {
      const result = await catalogService.getPlanById(req.params.planId);
      res.setHeader('Cache-Control', 'no-store');
      if (!result) {
        return res.status(404).json({
          success: false,
          error: `Unknown or inactive planId: ${req.params.planId}`,
        });
      }
      return res.json({
        success: true,
        version: result.version,
        etag: result.etag,
        plan: result.plan,
      });
    } catch (error) {
      return res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to verify plan',
      });
    }
  });

  router.get('/brand-copy', async (req: Request, res: Response) => {
    try {
      const envelope = await catalogService.getBrandCopy();
      res.setHeader('ETag', envelope.etag);
      res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');

      if (req.headers['if-none-match'] === envelope.etag) {
        return res.status(304).end();
      }
      return res.json({ success: true, ...envelope });
    } catch (error) {
      return res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to load brand copy catalog',
      });
    }
  });

  router.get('/all', async (req: Request, res: Response) => {
    try {
      const bundle = await catalogService.getFullCatalog();
      res.setHeader('ETag', bundle.etag);
      res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');

      if (req.headers['if-none-match'] === bundle.etag) {
        return res.status(304).end();
      }
      return res.json({
        success: true,
        etag: bundle.etag,
        plans: bundle.plans,
        brandCopy: bundle.brandCopy,
      });
    } catch (error) {
      return res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to load catalog bundle',
      });
    }
  });

  // ─── Authenticated SuperAdmin Write & Audit Endpoints ───────────────────

  router.put('/plans', requireSuperAdmin, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const parsed = UpdatePlansRequestSchema.parse(req.body);
      const updated = await catalogService.updatePlans(
        parsed.data,
        req.catalogActor!,
        parsed.summary
      );
      res.setHeader('ETag', updated.etag);
      res.setHeader('Cache-Control', 'no-store');
      return res.json({ success: true, ...updated });
    } catch (error) {
      if (error instanceof ZodError) {
        return res.status(400).json({
          success: false,
          error: 'Invalid plans catalog payload',
          issues: error.issues,
        });
      }
      return res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to update plans catalog',
      });
    }
  });

  router.put('/brand-copy', requireSuperAdmin, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const parsed = UpdateBrandCopyRequestSchema.parse(req.body);
      const updated = await catalogService.updateBrandCopy(
        parsed.data,
        req.catalogActor!,
        parsed.summary
      );
      res.setHeader('ETag', updated.etag);
      res.setHeader('Cache-Control', 'no-store');
      return res.json({ success: true, ...updated });
    } catch (error) {
      if (error instanceof ZodError) {
        return res.status(400).json({
          success: false,
          error: 'Invalid brand-copy catalog payload',
          issues: error.issues,
        });
      }
      return res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to update brand-copy catalog',
      });
    }
  });

  router.post('/cache/invalidate', requireSuperAdmin, (_req: AuthenticatedRequest, res: Response) => {
    const result = catalogService.invalidateCache();
    return res.json({ success: true, ...result });
  });

  router.get('/audit-logs', requireSuperAdmin, async (req: AuthenticatedRequest, res: Response) => {
    const limit = Number(req.query.limit || 25);
    const logs = await catalogService.getAuditLogs(Number.isFinite(limit) ? limit : 25);
    return res.json({ success: true, logs });
  });

  return router;
}
