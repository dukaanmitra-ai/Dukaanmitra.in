import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { EventRouter, CircuitBreakerError } from '../../core/events/event-router';
import { BaseEventSchema, EventSource, EventType } from '../../core/events/types';
import { verifyN8nSignature } from '../../core/events/n8n-dispatcher';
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
  n8nWebhookSecret?: string;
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

function getRawBodyForSigning(req: Request): string {
  const anyReq = req as Request & { rawBody?: string | Buffer };
  if (typeof anyReq.rawBody === 'string') return anyReq.rawBody;
  if (Buffer.isBuffer(anyReq.rawBody)) return anyReq.rawBody.toString('utf8');
  return req.body ? JSON.stringify(req.body) : '';
}

function isOutboxService(
  arg: OutboxService | IntegrationRoutesOptions | undefined
): arg is OutboxService {
  return Boolean(arg && typeof (arg as OutboxService).ingestEvent === 'function');
}

export function createIntegrationRoutes(
  eventRouter: EventRouter,
  outboxServiceOrOptions?: OutboxService | IntegrationRoutesOptions,
  maybeOptions: IntegrationRoutesOptions = {}
): Router {
  const router = Router();

  const outboxService = isOutboxService(outboxServiceOrOptions)
    ? outboxServiceOrOptions
    : undefined;
  const options: IntegrationRoutesOptions = isOutboxService(outboxServiceOrOptions)
    ? maybeOptions
    : outboxServiceOrOptions || {};

  const resolveN8nSecret = () =>
    options.n8nWebhookSecret ?? process.env.N8N_WEBHOOK_SECRET ?? 'dev-n8n-webhook-secret';

  /**
   * POST /n8n/callback
   * Authenticated inbound n8n callback route with HMAC-SHA256 verification
   * and recursive circuit breaker protection.
   */
  router.post('/n8n/callback', async (req: Request, res: Response) => {
    const signatureHeader =
      (req.headers['x-n8n-signature'] as string | undefined) ||
      (req.headers['x-dukaanmitra-signature'] as string | undefined);

    const rawBody = getRawBodyForSigning(req);
    if (!verifyN8nSignature(rawBody, signatureHeader, resolveN8nSecret())) {
      return res.status(401).json({
        success: false,
        error: 'Unauthorized: invalid or missing n8n HMAC signature',
      });
    }

    try {
      const incomingMeta =
        req.body?.metadata && typeof req.body.metadata === 'object' ? req.body.metadata : {};
      const currentDepth =
        typeof incomingMeta.recursionDepth === 'number'
          ? incomingMeta.recursionDepth
          : Number(req.headers['x-recursion-depth'] || 0);
      const correlationId =
        incomingMeta.correlationId ||
        (req.headers['x-correlation-id'] as string | undefined) ||
        `corr_${Date.now()}`;

      const event = BaseEventSchema.parse({
        type: req.body?.type || EventType.N8N_CALLBACK_RECEIVED,
        source: EventSource.N8N,
        payload: req.body?.payload || req.body || {},
        metadata: {
          ...incomingMeta,
          correlationId,
          recursionDepth: currentDepth,
          visitedNodes: Array.isArray(incomingMeta.visitedNodes) ? incomingMeta.visitedNodes : [],
          workflowNode: incomingMeta.workflowNode || req.body?.workflowNode || 'n8n_callback',
          tenantId: incomingMeta.tenantId || req.body?.tenantId,
          role: incomingMeta.role || (req.headers['x-user-role'] as string | undefined) || 'system',
        },
      });

      const saved = await eventRouter.route(event);
      return res.status(202).json({
        success: true,
        eventId: saved?.id,
        correlationId,
        recursionDepth: currentDepth,
      });
    } catch (error) {
      if (error instanceof CircuitBreakerError) {
        return res.status(429).json({
          success: false,
          error: error.message,
          eventId: error.eventId,
          alertEventId: error.alertEventId,
        });
      }
      const message = error instanceof Error ? error.message : 'Unknown error';
      if (message.startsWith('RBAC Denied:')) {
        return res.status(403).json({ success: false, error: message });
      }
      return res.status(400).json({ success: false, error: message });
    }
  });

  // Lightweight authenticated integration & n8n bridge mode (when mounted without OutboxService)
  if (!outboxService) {
    router.post(
      '/events',
      requireAuth,
      requireRoles('SUPER_ADMIN', 'STORE_OWNER', 'STORE_MANAGER', 'STAFF'),
      async (req: CanonicalAuthenticatedRequest, res: Response) => {
        try {
          const signatureHeader =
            (req.headers['x-n8n-signature'] as string | undefined) ||
            (req.headers['x-dukaanmitra-signature'] as string | undefined);

          // If caller claims N8N source or passes a signature header, strictly verify HMAC
          if (req.body?.source === EventSource.N8N || signatureHeader !== undefined) {
            const rawBody = getRawBodyForSigning(req);
            if (!verifyN8nSignature(rawBody, signatureHeader, resolveN8nSecret())) {
              return res.status(401).json({
                success: false,
                error: 'Unauthorized: invalid or missing HMAC signature',
              });
            }
          }

          const headerIdempotencyKey = req.header('idempotency-key')?.trim();
          const event = BaseEventSchema.parse({
            ...req.body,
            idempotencyKey: req.body?.idempotencyKey || headerIdempotencyKey,
            source: req.body?.source || EventSource.SYSTEM,
            metadata: {
              ...(req.body?.metadata || {}),
              actorId: req.actor?.actorId,
              actorRole: req.actor?.role,
            },
          });

          const saved = await eventRouter.route(event);
          return res.status(202).json({ success: true, eventId: saved?.id });
        } catch (error) {
          if (error instanceof CircuitBreakerError) {
            return res.status(429).json({
              success: false,
              error: error.message,
              eventId: error.eventId,
              alertEventId: error.alertEventId,
            });
          }
          const message = error instanceof Error ? error.message : 'Unknown error';
          if (message.startsWith('RBAC Denied:')) {
            return res.status(403).json({ success: false, error: message });
          }
          return res.status(400).json({ success: false, error: message });
        }
      }
    );

    return router;
  }

  // Full PostgreSQL Transactional Outbox & Approval Checkpoint mode (/integrations)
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
    const rawBody = getRawBodyForSigning(req);

    const tokenValid = Boolean(expectedServiceToken && providedToken === expectedServiceToken);
    const sigValid = Boolean(
      expectedHmacSecret && verifyHmacSha256(rawBody, providedSig, expectedHmacSecret)
    );

    // If neither secret is configured in non-production, still require a non-empty token or signature
    const isAuthenticated =
      expectedServiceToken || expectedHmacSecret ? tokenValid || sigValid : false;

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
      if (error instanceof CircuitBreakerError) {
        res.status(429).json({
          success: false,
          error: error.message,
          eventId: error.eventId,
          alertEventId: error.alertEventId,
        });
        return;
      }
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
