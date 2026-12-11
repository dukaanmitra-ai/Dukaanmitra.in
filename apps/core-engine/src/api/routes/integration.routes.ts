import { Router, Response } from 'express';
import { EventRouter } from '../../core/events/event-router';
import { BaseEventSchema, EventSource } from '../../core/events/types';
import { AuthenticatedRequest, requireIdempotencyKey } from '../middleware/auth.middleware';

export function createIntegrationRoutes(eventRouter: EventRouter): Router {
  const router = Router();

  router.post('/events', requireIdempotencyKey, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const event = BaseEventSchema.parse({
        ...req.body,
        idempotencyKey: req.idempotencyKey,
        source: req.body.source || EventSource.SYSTEM,
      });
      const saved = await eventRouter.route(event);
      res.status(202).json({ success: true, eventId: saved.id });
    } catch (error) {
      res.status(400).json({ success: false, error: error instanceof Error ? error.message : 'Unknown error' });
    }
  });

  return router;
}
