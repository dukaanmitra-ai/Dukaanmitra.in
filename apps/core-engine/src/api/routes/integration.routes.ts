import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { EventRouter } from '../../core/events/event-router';
import { BaseEventSchema, EventSource, EventType } from '../../core/events/types';
import {
  AuthenticatedRequest as CanonicalAuthenticatedRequest,
  requireAuth,
  requireRoles,
} from '../middleware/auth.middleware';
import {
  APPROVER_ROLES,
  ActorContext,
  canRoleIngestEvent,
  isValidActorRole,
  verifyHmacSha256,
} from '../../core/outbox/rbac';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  OutboxService,
} from '../../core/outbox/outbox.service';

export interface IntegrationRoutesOptions {
  serviceToken?: string;
  hmacSecret?: string;
}

interface OutboxAuthenticatedRequest extends Request {
  actor?: ActorContext;
}

const ResolveApprovalBodySchema = z.object({
  decision: z.enum(['APPROVED', 'REJECTED']),
  note: z.string().max(1000).optional(),
  actor: z
    .object({
      id: z.string().min(1),
      role: z.string().min(1),
    })
    .optional(),
});

const UpsertScheduleBodySchema = z.object({
  scheduleKey: z.string().min(1),
  eventType: z.nativeEnum(EventType),
  workflowKey: z.string().min(1),
  intervalMinutes: z.number().int().positive(),
  payload: z.record(z.any()).optional(),
  enabled: z.boolean().optional(),
  nextRunAt: z.string().datetime().optional(),
});

function extractActor(req: Request): { id?: string; role?: string } {
  const headerId = req.header('x-actor-id')?.trim();
  const headerRole = req.header('x-actor-role')?.trim();
  const bodyActor = req.body?.actor;

  return {
    id: headerId || (typeof bodyActor?.id === 'string' ? bodyActor.id.trim() : undefined),
    role: headerRole || (typeof bodyActor?.role === 'string' ? bodyActor.role.trim() : undefined),
  };
}

export function createIntegrationRoutes(
  eventRouter: EventRouter,
  outboxService?: OutboxService,
  options: IntegrationRoutesOptions = {}
): Router {
  const router = Router();

  if (!outboxService) {
    router.use(requireAuth);

    router.post(
      '/events',
      requireRoles('SUPER_ADMIN', 'STORE_OWNER', 'STORE_MANAGER', 'STAFF'),
      async (req: CanonicalAuthenticatedRequest, res: Response) => {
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
          res.status(400).json({
            success: false,
            error: error instanceof Error ? error.message : 'Unknown error',
          });
        }
      }
    );

    return router;
  }

  const expectedServiceToken =
    options.serviceToken ??
    process.env.INTEGRATION_SERVICE_TOKEN ??
    process.env.CORE_ENGINE_SERVICE_TOKEN ??
    '';

  const expectedHmacSecret =
    options.hmacSecret ??
    process.env.INTEGRATION_HMAC_SECRET ??
    process.env.CORE_ENGINE_HMAC_SECRET ??
    '';

  /**
   * 1. Service authentication middleware: verifies either X-Service-Token
   *    or HMAC-SHA256 signature (X-DukaanMitra-Signature).
   */
  const authenticateService = async (
    req: OutboxAuthenticatedRequest,
    res: Response,
    next: NextFunction
  ) => {
    const providedToken = req.header('x-service-token')?.trim();
    const providedSig = req.header('x-dukaanmitra-signature')?.trim();
    const rawBody = Buffer.isBuffer(req.rawBody)
      ? req.rawBody.toString('utf8')
      : typeof req.rawBody === 'string'
        ? req.rawBody
        : req.body
          ? JSON.stringify(req.body)
          : '';

    const tokenValid = Boolean(expectedServiceToken && providedToken === expectedServiceToken);
    const sigValid = Boolean(
      expectedHmacSecret && verifyHmacSha256(rawBody, providedSig, expectedHmacSecret)
    );

    // If neither secret is configured in non-production, still require a non-empty token or signature
    const isAuthenticated =
      expectedServiceToken || expectedHmacSecret
        ? tokenValid || sigValid
        : false;

    if (!isAuthenticated) {
      const actor = extractActor(req);
      await outboxService.recordAudit({
        actorId: actor.id,
        actorRole: actor.role,
        action: 'integration:auth',
        endpoint: req.originalUrl || req.path,
        outcome: 'DENIED',
        statusCode: 401,
        reason: 'Missing or invalid service authentication credentials',
      });
      res.status(401).json({
        success: false,
        error: 'Unauthorized: valid service token or HMAC signature required',
      });
      return;
    }

    next();
  };

  /**
   * 2. 5-tier RBAC actor extraction & validation middleware.
   */
  const validateActor = async (
    req: OutboxAuthenticatedRequest,
    res: Response,
    next: NextFunction
  ) => {
    const { id, role } = extractActor(req);
    if (!id || !role || !isValidActorRole(role)) {
      await outboxService.recordAudit({
        actorId: id,
        actorRole: role,
        action: 'integration:rbac',
        endpoint: req.originalUrl || req.path,
        outcome: 'DENIED',
        statusCode: 403,
        reason: `Invalid or missing 5-tier RBAC actor role '${role || 'none'}'`,
      });
      res.status(403).json({
        success: false,
        error:
          'Forbidden: valid actor id and 5-tier RBAC role (super_admin, sales_rep, delivery_lead, finance, client) required',
      });
      return;
    }

    req.actor = { id, role };
    next();
  };

  router.use(authenticateService);
  router.use(validateActor);

  /**
   * POST /integrations/events
   * Persists an event and its outbox/approval records atomically in PostgreSQL,
   * enforces strict 5-tier RBAC per event type, and routes internal agents for
   * non-duplicate events.
   */
  router.post('/events', async (req: OutboxAuthenticatedRequest, res: Response) => {
    const actor = req.actor!;
    try {
      const headerIdempotencyKey = req.header('idempotency-key')?.trim();
      const event = BaseEventSchema.parse({
        ...req.body,
        idempotencyKey: req.body?.idempotencyKey || headerIdempotencyKey,
        source: req.body?.source || EventSource.SYSTEM,
      });

      if (!canRoleIngestEvent(actor.role, event.type)) {
        await outboxService.recordAudit({
          actorId: actor.id,
          actorRole: actor.role,
          action: `event:ingest:${event.type}`,
          endpoint: '/integrations/events',
          outcome: 'DENIED',
          statusCode: 403,
          reason: `Role '${actor.role}' is not permitted to ingest event type '${event.type}'`,
          metadata: { eventType: event.type, idempotencyKey: event.idempotencyKey },
        });
        res.status(403).json({
          success: false,
          error: `Forbidden: role '${actor.role}' cannot trigger '${event.type}'`,
        });
        return;
      }

      const result = await outboxService.ingestEvent(event, actor);

      if (!result.duplicate) {
        await eventRouter.dispatchInternal(result.event);
      }

      await outboxService.recordAudit({
        actorId: actor.id,
        actorRole: actor.role,
        action: `event:ingest:${event.type}`,
        endpoint: '/integrations/events',
        outcome: 'ALLOWED',
        statusCode: 202,
        metadata: {
          eventId: result.event.id,
          duplicate: result.duplicate,
          outboxId: result.outboxId,
          approvalCheckpointId: result.approvalCheckpointId,
        },
      });

      res.status(202).json({
        success: true,
        eventId: result.event.id,
        idempotencyKey: result.event.idempotencyKey,
        duplicate: result.duplicate,
        outboxId: result.outboxId,
        outboxStatus: result.outboxStatus,
        approvalCheckpointId: result.approvalCheckpointId,
        approvalStatus: result.approvalStatus,
      });
    } catch (error) {
      res.status(400).json({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  });

  /**
   * GET /integrations/approvals
   * Lists approval checkpoints (super_admin & finance only).
   */
  router.get('/approvals', async (req: OutboxAuthenticatedRequest, res: Response) => {
    const actor = req.actor!;
    if (!APPROVER_ROLES.includes(actor.role)) {
      await outboxService.recordAudit({
        actorId: actor.id,
        actorRole: actor.role,
        action: 'approval:list',
        endpoint: '/integrations/approvals',
        outcome: 'DENIED',
        statusCode: 403,
        reason: `Role '${actor.role}' cannot inspect approval checkpoints`,
      });
      res.status(403).json({
        success: false,
        error: 'Forbidden: super_admin or finance role required',
      });
      return;
    }

    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    const approvals = await outboxService.listApprovals(status);
    res.json({ success: true, approvals });
  });

  /**
   * POST /integrations/approvals/:id/resolve
   * Approves or rejects a pending human-in-the-loop ApprovalCheckpoint.
   */
  router.post('/approvals/:id/resolve', async (req: OutboxAuthenticatedRequest, res: Response) => {
    const actor = req.actor!;
    const checkpointId = req.params.id;

    if (!APPROVER_ROLES.includes(actor.role)) {
      await outboxService.recordAudit({
        actorId: actor.id,
        actorRole: actor.role,
        action: 'approval:resolve',
        endpoint: `/integrations/approvals/${checkpointId}/resolve`,
        outcome: 'DENIED',
        statusCode: 403,
        reason: `Role '${actor.role}' is not authorized to resolve approvals`,
        metadata: { checkpointId },
      });
      res.status(403).json({
        success: false,
        error: 'Forbidden: only super_admin or finance can resolve approval checkpoints',
      });
      return;
    }

    try {
      const parsed = ResolveApprovalBodySchema.parse(req.body);
      const resolution = await outboxService.resolveApproval(
        checkpointId,
        parsed.decision,
        actor,
        parsed.note
      );

      await outboxService.recordAudit({
        actorId: actor.id,
        actorRole: actor.role,
        action: `approval:${parsed.decision.toLowerCase()}`,
        endpoint: `/integrations/approvals/${checkpointId}/resolve`,
        outcome: 'ALLOWED',
        statusCode: 200,
        metadata: {
          checkpointId,
          outboxId: resolution.outbox?.id,
          decision: parsed.decision,
        },
      });

      res.json({
        success: true,
        checkpoint: resolution.checkpoint,
        outbox: resolution.outbox,
        resolvedEventId: resolution.resolvedEventId,
      });
    } catch (error) {
      if (error instanceof ForbiddenError) {
        await outboxService.recordAudit({
          actorId: actor.id,
          actorRole: actor.role,
          action: 'approval:resolve',
          endpoint: `/integrations/approvals/${checkpointId}/resolve`,
          outcome: 'DENIED',
          statusCode: 403,
          reason: error.message,
          metadata: { checkpointId },
        });
        res.status(403).json({ success: false, error: error.message });
        return;
      }
      if (error instanceof NotFoundError) {
        res.status(404).json({ success: false, error: error.message });
        return;
      }
      if (error instanceof ConflictError) {
        res.status(409).json({ success: false, error: error.message });
        return;
      }
      res.status(400).json({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  });

  /**
   * GET /integrations/outbox
   * Lists WorkflowOutbox records for monitoring & dead-letter inspection.
   */
  router.get('/outbox', async (req: OutboxAuthenticatedRequest, res: Response) => {
    const actor = req.actor!;
    if (!APPROVER_ROLES.includes(actor.role)) {
      await outboxService.recordAudit({
        actorId: actor.id,
        actorRole: actor.role,
        action: 'outbox:list',
        endpoint: '/integrations/outbox',
        outcome: 'DENIED',
        statusCode: 403,
        reason: `Role '${actor.role}' cannot inspect workflow outbox`,
      });
      res.status(403).json({
        success: false,
        error: 'Forbidden: super_admin or finance role required',
      });
      return;
    }

    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    const items = await outboxService.listOutbox(status);
    res.json({ success: true, items });
  });

  /**
   * POST /integrations/schedules
   * Creates or updates a PostgreSQL-backed WorkflowSchedule cursor.
   */
  router.post('/schedules', async (req: OutboxAuthenticatedRequest, res: Response) => {
    const actor = req.actor!;
    if (!APPROVER_ROLES.includes(actor.role)) {
      await outboxService.recordAudit({
        actorId: actor.id,
        actorRole: actor.role,
        action: 'schedule:upsert',
        endpoint: '/integrations/schedules',
        outcome: 'DENIED',
        statusCode: 403,
        reason: `Role '${actor.role}' cannot manage workflow schedules`,
      });
      res.status(403).json({
        success: false,
        error: 'Forbidden: super_admin or finance role required',
      });
      return;
    }

    try {
      const parsed = UpsertScheduleBodySchema.parse(req.body);
      const schedule = await outboxService.upsertSchedule({
        ...parsed,
        nextRunAt: parsed.nextRunAt ? new Date(parsed.nextRunAt) : undefined,
      });
      res.status(201).json({ success: true, schedule });
    } catch (error) {
      res.status(400).json({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  });

  return router;
}
