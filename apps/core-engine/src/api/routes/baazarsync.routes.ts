import { Router, Request, Response } from 'express';
import { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { EventRouter } from '../../core/events/event-router';
import { EventSource, EventType } from '../../core/events/types';
import { OutboxService } from '../../core/outbox/outbox.service';
import {
  authenticateRbacActor,
  requireRbacRoles,
  requireTenantIsolation,
} from '../middleware/rbac.middleware';

const BaazarSyncEventSchema = z.object({
  storeId: z.string().min(1),
  orderId: z.string().min(1),
  status: z.string().min(1),
  deliveryPartner: z.string().optional(),
  etaMinutes: z.number().int().nonnegative().optional(),
  customerPhone: z.string().optional(),
  idempotencyKey: z.string().min(1).optional(),
});

export interface BaazarSyncRoutesOptions {
  serviceToken?: string;
  hmacSecret?: string;
  jwtSecret?: string;
}

/**
 * Role-checked BaazarSync routes for marketplace/delivery status synchronization
 * routed through PostgreSQL transactional outbox -> n8n.
 */
export function createBaazarSyncRoutes(
  prisma: PrismaClient,
  eventRouter: EventRouter,
  outboxService: OutboxService,
  options: BaazarSyncRoutesOptions = {}
): Router {
  const router = Router();

  const authRbac = authenticateRbacActor({
    prisma,
    outboxService,
    serviceToken: options.serviceToken,
    hmacSecret: options.hmacSecret,
    jwtSecret: options.jwtSecret,
  });

  const storeIsolation = requireTenantIsolation(prisma, outboxService, {
    paramName: 'storeId',
    allowFinanceCrossStore: true,
  });

  router.get(
    '/status',
    authRbac,
    requireRbacRoles(
      outboxService,
      ['super_admin', 'delivery_lead', 'finance', 'sales_rep'],
      'baazarsync:status'
    ),
    async (_req: Request, res: Response) => {
      res.json({
        success: true,
        service: 'baazarsync',
        status: 'connected',
        timestamp: new Date().toISOString(),
      });
    }
  );

  router.post(
    '/delivery-status',
    authRbac,
    requireRbacRoles(
      outboxService,
      ['super_admin', 'delivery_lead'],
      'baazarsync:delivery_status'
    ),
    storeIsolation,
    async (req: Request, res: Response) => {
      try {
        const parsed = BaazarSyncEventSchema.parse(req.body);
        const idempotencyKey =
          parsed.idempotencyKey ||
          req.header('idempotency-key')?.trim() ||
          `baazarsync:${parsed.storeId}:${parsed.orderId}:${parsed.status}`;

        const result = await outboxService.ingestEvent(
          {
            type: EventType.DELIVERY_STATUS_UPDATED,
            source: EventSource.SYSTEM,
            idempotencyKey,
            payload: {
              storeId: parsed.storeId,
              orderId: parsed.orderId,
              status: parsed.status,
              deliveryPartner: parsed.deliveryPartner,
              etaMinutes: parsed.etaMinutes,
              customerPhone: parsed.customerPhone,
            },
            metadata: {
              channel: 'baazarsync',
              actorId: req.rbacActor!.id,
              actorRole: req.rbacActor!.role,
            },
          },
          {
            id: req.rbacActor!.id,
            role: req.rbacActor!.role,
          }
        );

        if (!result.duplicate) {
          await eventRouter.dispatchInternal(result.event);
        }

        res.status(202).json({
          success: true,
          eventId: result.event.id,
          outboxId: result.outboxId,
          duplicate: result.duplicate,
        });
      } catch (err) {
        res.status(400).json({
          success: false,
          error: err instanceof Error ? err.message : 'BaazarSync event ingestion failed',
        });
      }
    }
  );

  return router;
}
