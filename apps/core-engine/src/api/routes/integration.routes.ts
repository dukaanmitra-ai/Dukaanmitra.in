import { Router, Request, Response } from 'express';
import { EventRouter, CircuitBreakerError } from '../../core/events/event-router';
import { BaseEventSchema, EventSource, EventType } from '../../core/events/types';
import { verifyN8nSignature } from '../../core/events/n8n-dispatcher';

export interface IntegrationRoutesOptions {
  n8nWebhookSecret?: string;
}

function getRawBodyForSigning(req: Request): string {
  const anyReq = req as Request & { rawBody?: string | Buffer };
  if (typeof anyReq.rawBody === 'string') return anyReq.rawBody;
  if (Buffer.isBuffer(anyReq.rawBody)) return anyReq.rawBody.toString('utf8');
  return JSON.stringify(req.body ?? {});
}

export function createIntegrationRoutes(
  eventRouter: EventRouter,
  options: IntegrationRoutesOptions = {}
): Router {
  const router = Router();

  const resolveSecret = () =>
    options.n8nWebhookSecret ?? process.env.N8N_WEBHOOK_SECRET ?? 'dev-n8n-webhook-secret';

  router.post('/events', async (req: Request, res: Response) => {
    try {
      const signatureHeader =
        (req.headers['x-n8n-signature'] as string | undefined) ||
        (req.headers['x-dukaanmitra-signature'] as string | undefined);

      // If caller claims N8N source or passes a signature header, strictly verify HMAC
      if (req.body?.source === EventSource.N8N || signatureHeader !== undefined) {
        const rawBody = getRawBodyForSigning(req);
        if (!verifyN8nSignature(rawBody, signatureHeader, resolveSecret())) {
          return res.status(401).json({
            success: false,
            error: 'Unauthorized: invalid or missing HMAC signature',
          });
        }
      }

      const event = BaseEventSchema.parse({
        ...req.body,
        source: req.body.source || EventSource.SYSTEM,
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
  });

  // Authenticated inbound n8n callback route
  router.post('/n8n/callback', async (req: Request, res: Response) => {
    const signatureHeader =
      (req.headers['x-n8n-signature'] as string | undefined) ||
      (req.headers['x-dukaanmitra-signature'] as string | undefined);

    const rawBody = getRawBodyForSigning(req);
    if (!verifyN8nSignature(rawBody, signatureHeader, resolveSecret())) {
      return res.status(401).json({
        success: false,
        error: 'Unauthorized: invalid or missing n8n HMAC signature',
      });
    }

    try {
      const incomingMeta = (req.body?.metadata && typeof req.body.metadata === 'object') ? req.body.metadata : {};
      const currentDepth = typeof incomingMeta.recursionDepth === 'number'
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

  return router;
}
