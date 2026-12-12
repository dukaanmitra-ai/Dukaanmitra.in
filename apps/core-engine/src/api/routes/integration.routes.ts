import { Router, Response } from 'express';
import { EventRouter } from '../../core/events/event-router';
import { BaseEventSchema, EventSource } from '../../core/events/types';
import { AuthenticatedRequest, requireAuth, requireRoles } from '../middleware/auth.middleware';

export function createIntegrationRoutes(eventRouter: EventRouter): Router {
  const router = Router();

  router.use(requireAuth);

  router.post(
    '/events',
    requireRoles('SUPER_ADMIN', 'STORE_OWNER', 'STORE_MANAGER', 'STAFF'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const event = BaseEventSchema.parse({
          ...req.body,
          source: req.body?.source || EventSource.SYSTEM,
          metadata: {
            ...(req.body?.metadata || {}),
            actorId: req.actor?.actorId,
            actorRole: req.actor?.role,
          },
        });
        await eventRouter.route(event);
        res.status(202).json({ success: true });
      } catch (error) {
        res.status(400).json({ success: false, error: error instanceof Error ? error.message : 'Unknown error' });
      }
    }
  );

  return router;
}
