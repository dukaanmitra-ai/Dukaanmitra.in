import { Router, Response } from 'express';
import {
  AuthenticatedRequest,
  canIngestEvent,
  requireAuth,
} from '../../core/auth/rbac';
import { ApprovalService, ServiceError } from '../../core/services/approval.service';
import { AuditService } from '../../core/services/audit.service';
import { N8nDispatcherService } from '../../core/services/n8n-dispatcher.service';
import { PushService } from '../../core/services/push.service';
import { EventRouter } from '../../core/events/event-router';
import { BaseEventSchema, EventSource, EventType } from '../../core/events/types';

export interface V1RouteDeps {
  approvalService: ApprovalService;
  auditService: AuditService;
  n8nDispatcher: N8nDispatcherService;
  pushService: PushService;
  eventRouter: EventRouter;
}

function getIdempotencyKey(req: AuthenticatedRequest): string {
  return (
    req.header('idempotency-key') ||
    req.header('x-idempotency-key') ||
    (req.body && typeof req.body.idempotencyKey === 'string' ? req.body.idempotencyKey : '')
  ).trim();
}

function handleError(res: Response, err: unknown) {
  if (err instanceof ServiceError) {
    return res.status(err.statusCode).json({ success: false, error: err.message });
  }
  const message = err instanceof Error ? err.message : 'Internal server error';
  return res.status(400).json({ success: false, error: message });
}

export function createV1Routes(deps: V1RouteDeps): Router {
  const router = Router();
  const { approvalService, auditService, n8nDispatcher, pushService, eventRouter } = deps;

  // Health & queue durability status
  router.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'dukaanmitra-core-engine',
      queueMode: eventRouter.getQueueMode(),
      durableQueue: eventRouter.isDurable(),
      timestamp: new Date().toISOString(),
    });
  });

  // ─── Real-Time Approvals SSE Stream (Studio OS, Desktop .exe, Android) ────
  router.get('/approvals/stream', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const onEvent = (evt: { type: string; timestamp: string; data: any }) => {
      res.write(`event: ${evt.type}\n`);
      res.write(`data: ${JSON.stringify(evt)}\n\n`);
    };

    res.write(`event: connected\ndata: ${JSON.stringify({ actorId: req.actor!.actorId, role: req.actor!.role })}\n\n`);
    approvalService.stream.on('event', onEvent);

    const heartbeat = setInterval(() => {
      res.write(`: heartbeat ${Date.now()}\n\n`);
    }, 25000);

    req.on('close', () => {
      clearInterval(heartbeat);
      approvalService.stream.off('event', onEvent);
    });
  });

  // ─── Canonical Approval Queue ─────────────────────────────────────────────
  router.get('/approvals', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const storeId = typeof req.query.storeId === 'string' ? req.query.storeId : undefined;
      const status = typeof req.query.status === 'string' ? req.query.status : undefined;
      const proposals = await approvalService.listProposals(req.actor!, { storeId, status });
      res.json({ success: true, proposals });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/approvals', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const idempotencyKey = getIdempotencyKey(req);
      const { storeId, actionType, requiredRole, source, payload, expiresInMinutes } = req.body || {};
      if (!storeId || !actionType || !payload) {
        return res.status(400).json({ success: false, error: 'storeId, actionType, and payload are required' });
      }
      const result = await approvalService.createProposal(req.actor!, {
        storeId,
        actionType,
        requiredRole,
        source,
        payload,
        idempotencyKey,
        expiresInMinutes,
      });
      res.status(result.deduplicated ? 200 : 201).json({
        success: true,
        deduplicated: result.deduplicated,
        proposal: result.proposal,
      });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.get('/approvals/:id', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const proposal = await approvalService.getProposalById(req.actor!, req.params.id);
      res.json({ success: true, proposal });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/approvals/:id/approve', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const idempotencyKey = getIdempotencyKey(req);
      const reason = typeof req.body?.reason === 'string' ? req.body.reason : undefined;
      const result = await approvalService.approveProposal(req.actor!, req.params.id, {
        idempotencyKey,
        reason,
      });
      res.status(200).json({
        success: true,
        deduplicated: result.deduplicated,
        proposal: result.proposal,
        ledgerEntry: result.ledgerEntry,
        n8nDispatch: result.n8nDispatch,
      });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/approvals/:id/reject', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const idempotencyKey = getIdempotencyKey(req);
      const reason = typeof req.body?.reason === 'string' ? req.body.reason : 'Rejected by reviewer';
      const result = await approvalService.rejectProposal(req.actor!, req.params.id, {
        idempotencyKey,
        reason,
      });
      res.status(200).json({
        success: true,
        deduplicated: result.deduplicated,
        proposal: result.proposal,
      });
    } catch (err) {
      handleError(res, err);
    }
  });

  // ─── Canonical Ledger API (replaces direct browser Firebase writes) ───────
  router.get('/ledger', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const storeId = (req.query.storeId as string) || req.actor!.storeId;
      if (!storeId) {
        return res.status(400).json({ success: false, error: 'storeId query parameter is required' });
      }
      if (req.actor!.role === 'client' && req.actor!.storeId && req.actor!.storeId !== storeId) {
        return res.status(403).json({ success: false, error: 'Forbidden: cannot read another store ledger' });
      }
      const entries = await approvalService.listLedgerEntries(storeId, Number(req.query.limit) || 50);
      res.json({ success: true, entries });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.post('/ledger', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const idempotencyKey = getIdempotencyKey(req);
      const { storeId, customerId, customerName, customerPhone, entryType, amount, description, source, requiresApproval } =
        req.body || {};

      if (!storeId || !entryType || typeof amount !== 'number') {
        return res.status(400).json({ success: false, error: 'storeId, entryType, and numeric amount are required' });
      }

      const HIGH_RISK_THRESHOLD = Number(process.env.HIGH_RISK_LEDGER_THRESHOLD || 5000);
      const mustQueueApproval = Boolean(requiresApproval) || (amount >= HIGH_RISK_THRESHOLD && req.actor!.role !== 'super_admin');

      if (mustQueueApproval) {
        const result = await approvalService.createProposal(req.actor!, {
          storeId,
          actionType: 'ledger_posting',
          requiredRole: 'super_admin',
          source: source || req.actor!.source || 'STUDIO_OS',
          idempotencyKey,
          payload: { customerId, customerName, customerPhone, entryType, amount, description },
        });
        return res.status(202).json({
          success: true,
          requiresApproval: true,
          deduplicated: result.deduplicated,
          proposal: result.proposal,
        });
      }

      const result = await approvalService.postLedgerEntry(req.actor!, {
        storeId,
        customerId,
        customerName,
        customerPhone,
        entryType,
        amount,
        description,
        source,
        idempotencyKey,
      });

      await auditService.record({
        storeId,
        actorId: req.actor!.actorId,
        actorRole: req.actor!.role,
        action: 'ledger.posted',
        entityType: 'LedgerEntry',
        entityId: result.entry.id,
        outcome: 'ALLOWED',
        details: { amount, entryType, deduplicated: result.deduplicated },
      });

      res.status(result.deduplicated ? 200 : 201).json({
        success: true,
        deduplicated: result.deduplicated,
        entry: result.entry,
      });
    } catch (err) {
      handleError(res, err);
    }
  });

  // ─── Canonical Event Log & Ingestion (RBAC + Idempotency) ─────────────────
  router.post('/events', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const idempotencyKey = getIdempotencyKey(req);
      if (!idempotencyKey) {
        return res.status(400).json({ success: false, error: 'Idempotency-Key header is required for event ingestion' });
      }

      const { type, source, payload, metadata } = req.body || {};
      if (!type || !payload) {
        return res.status(400).json({ success: false, error: 'type and payload are required' });
      }

      if (!canIngestEvent(req.actor!.role, type)) {
        await auditService.record({
          storeId: payload.storeId,
          actorId: req.actor!.actorId,
          actorRole: req.actor!.role,
          action: 'event.ingest_denied',
          entityType: 'Event',
          outcome: 'DENIED',
          reason: `Role '${req.actor!.role}' is not authorized to ingest event type '${type}'`,
          details: { type },
        });
        return res.status(403).json({
          success: false,
          error: `Forbidden: role '${req.actor!.role}' cannot ingest event '${type}'`,
        });
      }

      const parsed = BaseEventSchema.parse({
        type: type as EventType,
        source: (source as EventSource) || (req.actor!.source as EventSource) || EventSource.STUDIO_OS,
        payload: { ...payload, idempotencyKey },
        metadata,
        idempotencyKey,
        actorId: req.actor!.actorId,
        actorRole: req.actor!.role,
      });

      const saved = await eventRouter.route(parsed);

      await auditService.record({
        storeId: payload.storeId,
        actorId: req.actor!.actorId,
        actorRole: req.actor!.role,
        action: 'event.ingested',
        entityType: 'Event',
        entityId: saved.id,
        outcome: 'ALLOWED',
        details: { type: saved.type, deduplicated: saved.deduplicated },
      });

      res.status(saved.deduplicated ? 200 : 202).json({
        success: true,
        deduplicated: Boolean(saved.deduplicated),
        event: saved,
      });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.get('/events', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const events = await eventRouter.getEventStore().listRecent(Number(req.query.limit) || 100);
      res.json({ success: true, events });
    } catch (err) {
      handleError(res, err);
    }
  });

  // ─── Immutable Audit Log & n8n Dispatch Inspection ────────────────────────
  router.get('/audit-logs', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      if (req.actor!.role !== 'super_admin' && req.actor!.role !== 'finance') {
        return res.status(403).json({ success: false, error: 'Forbidden: audit logs require super_admin or finance role' });
      }
      const logs = await auditService.list({
        storeId: typeof req.query.storeId === 'string' ? req.query.storeId : undefined,
        entityId: typeof req.query.entityId === 'string' ? req.query.entityId : undefined,
        outcome: req.query.outcome === 'ALLOWED' || req.query.outcome === 'DENIED' ? req.query.outcome : undefined,
        limit: Number(req.query.limit) || 100,
      });
      res.json({ success: true, logs });
    } catch (err) {
      handleError(res, err);
    }
  });

  router.get('/n8n/dispatches', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      if (req.actor!.role !== 'super_admin') {
        return res.status(403).json({ success: false, error: 'Forbidden: super_admin role required' });
      }
      const dispatches = await n8nDispatcher.listDispatches();
      res.json({ success: true, dispatches });
    } catch (err) {
      handleError(res, err);
    }
  });

  // ─── Android & Desktop Push Token Registration ────────────────────────────
  router.post('/devices/push-token', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { token, platform, storeId } = req.body || {};
      if (!token || !platform) {
        return res.status(400).json({ success: false, error: 'token and platform are required' });
      }
      const record = await pushService.registerToken({
        userId: req.actor!.actorId,
        role: req.actor!.role,
        storeId: storeId || req.actor!.storeId,
        platform,
        token,
      });
      res.status(201).json({ success: true, device: record });
    } catch (err) {
      handleError(res, err);
    }
  });

  return router;
}
