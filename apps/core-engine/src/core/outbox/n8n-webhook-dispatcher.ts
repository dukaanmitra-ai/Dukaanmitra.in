import axios from 'axios';
import crypto from 'crypto';
import Queue from 'bull';
import { BaseEvent, EventStatus, EventType } from '../events/types';
import { EventStore } from '../events/event-store';
import { ActorContext, ActorRole, isValidActorRole, signHmacSha256 } from './rbac';
import { resolveWorkflowRoute, WorkflowConfigOptions } from './workflow-config';

export interface N8nDispatchResult {
  dispatched: boolean;
  statusCode?: number;
  attempts: number;
  workflowKey: string;
  targetUrl: string;
  idempotencyKey: string;
  data?: any;
  error?: string;
}

export type N8nHttpPostFn = (
  url: string,
  rawBody: string,
  headers: Record<string, string>,
  timeoutMs: number
) => Promise<{ status: number; data?: any }>;

export interface N8nWebhookDispatcherOptions {
  webhookSecret?: string;
  workflowConfig?: WorkflowConfigOptions;
  maxAttempts?: number;
  baseBackoffMs?: number;
  httpTimeoutMs?: number;
  httpPost?: N8nHttpPostFn;
  sleep?: (ms: number) => Promise<void>;
}

const defaultHttpPost: N8nHttpPostFn = async (url, rawBody, headers, timeoutMs) => {
  const response = await axios.post(url, rawBody, {
    headers,
    timeout: timeoutMs,
    validateStatus: () => true,
  });
  return { status: response.status, data: response.data };
};

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const DEFAULT_ROLE_FOR_EVENT: Partial<Record<EventType, ActorRole>> = {
  [EventType.STORE_ONBOARDED]: 'sales_rep',
  [EventType.MERCHANT_ONBOARDING_HANDOFF]: 'sales_rep',
  [EventType.DELIVERY_STATUS_UPDATED]: 'delivery_lead',
  [EventType.KHATA_PARSED]: 'finance',
  [EventType.SALE_ADD]: 'finance',
  [EventType.MRR_REPORT_SCHEDULED]: 'finance',
  [EventType.APPROVAL_REQUIRED]: 'finance',
  [EventType.APPROVAL_RESOLVED]: 'super_admin',
  [EventType.WHATSAPP_MESSAGE_RECEIVED]: 'client',
  [EventType.OUTBOUND_MESSAGE_READY]: 'sales_rep',
  [EventType.MEDIA_RECEIVED]: 'client',
};

export function resolveEventActor(event: BaseEvent): ActorContext {
  const meta = event.metadata || {};
  const payload = event.payload || {};
  const rawRole = meta.actorRole || payload.actor?.role;
  const rawId = meta.actorId || payload.actor?.id;
  const role: ActorRole = isValidActorRole(rawRole)
    ? rawRole
    : DEFAULT_ROLE_FOR_EVENT[event.type] || 'super_admin';
  const id = typeof rawId === 'string' && rawId.trim() ? rawId.trim() : `core-engine:${event.source || 'SYSTEM'}`;
  return { id, role };
}

/**
 * Centralized HMAC-SHA256 signed n8n webhook dispatcher with 5-tier RBAC actor
 * claims, idempotency keys, and bounded exponential backoff retries.
 */
export class N8nWebhookDispatcher {
  private eventStore?: EventStore;
  private webhookSecret: string;
  private workflowConfig: WorkflowConfigOptions;
  private maxAttempts: number;
  private baseBackoffMs: number;
  private httpTimeoutMs: number;
  private httpPost: N8nHttpPostFn;
  private sleep: (ms: number) => Promise<void>;

  constructor(eventStore?: EventStore, options: N8nWebhookDispatcherOptions = {}) {
    this.eventStore = eventStore;
    this.webhookSecret =
      options.webhookSecret ||
      process.env.N8N_WEBHOOK_SECRET ||
      process.env.INTEGRATION_HMAC_SECRET ||
      'dukaanmitra-dev-webhook-secret';
    this.maxAttempts = options.maxAttempts ?? Number(process.env.OUTBOX_MAX_ATTEMPTS || 3);
    this.workflowConfig = {
      ...(options.workflowConfig || {}),
      defaultMaxAttempts: options.workflowConfig?.defaultMaxAttempts ?? this.maxAttempts,
    };
    this.baseBackoffMs = options.baseBackoffMs ?? Number(process.env.OUTBOX_BASE_BACKOFF_MS || 500);
    this.httpTimeoutMs = options.httpTimeoutMs ?? Number(process.env.OUTBOX_HTTP_TIMEOUT_MS || 10000);
    this.httpPost = options.httpPost || defaultHttpPost;
    this.sleep = options.sleep || defaultSleep;
  }

  calculateBackoffMs(attemptNumber: number): number {
    return this.baseBackoffMs * Math.pow(2, Math.max(0, attemptNumber - 1));
  }

  async process(job: Queue.Job<BaseEvent>): Promise<void> {
    await this.dispatchEvent(job.data);
  }

  async dispatchEvent(event: BaseEvent): Promise<N8nDispatchResult> {
    const route = resolveWorkflowRoute(event.type, this.workflowConfig);
    const workflowKey = route?.workflowKey || event.type.toLowerCase().replace(/_/g, '-');
    const baseUrl = (
      this.workflowConfig.baseUrl ||
      process.env.N8N_WEBHOOK_BASE_URL ||
      'http://n8n:5678/webhook'
    ).replace(/\/+$/, '');
    const targetUrl = route?.targetUrl || `${baseUrl}/${workflowKey}`;

    const actor = resolveEventActor(event);
    const idempotencyKey =
      event.idempotencyKey ||
      (typeof event.metadata?.idempotencyKey === 'string' && event.metadata.idempotencyKey) ||
      (event.id ? `evt:${event.id}` : `evt:${event.type}:${crypto.randomUUID()}`);

    const result = await this.dispatchWebhook(
      workflowKey,
      {
        eventId: event.id || `evt_${crypto.randomUUID()}`,
        eventType: event.type,
        source: event.source,
        payload: event.payload,
        metadata: event.metadata || {},
      },
      {
        targetUrl,
        actor,
        idempotencyKey,
        maxAttempts: route?.maxAttempts ?? this.maxAttempts,
      }
    );

    if (this.eventStore && event.id) {
      await this.eventStore
        .updateStatus(event.id, result.dispatched ? EventStatus.COMPLETED : EventStatus.FAILED)
        .catch(() => {});
    }

    return result;
  }

  async dispatchWebhook(
    workflowKey: string,
    payload: Record<string, any>,
    options: {
      targetUrl?: string;
      actor?: ActorContext;
      idempotencyKey?: string;
      maxAttempts?: number;
    } = {}
  ): Promise<N8nDispatchResult> {
    const baseUrl = (
      this.workflowConfig.baseUrl ||
      process.env.N8N_WEBHOOK_BASE_URL ||
      'http://n8n:5678/webhook'
    ).replace(/\/+$/, '');
    const targetUrl = options.targetUrl || `${baseUrl}/${workflowKey}`;
    const actor: ActorContext =
      options.actor && isValidActorRole(options.actor.role)
        ? options.actor
        : { id: 'core-engine:dispatcher', role: 'super_admin' };
    const idempotencyKey =
      options.idempotencyKey || `n8n:${workflowKey}:${crypto.randomUUID()}`;
    const maxAttempts = Math.max(1, options.maxAttempts ?? this.maxAttempts);

    let lastStatusCode: number | undefined;
    let lastError: string | undefined;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const timestamp = new Date().toISOString();
      const rawBody = JSON.stringify({
        workflowKey,
        idempotencyKey,
        actor,
        timestamp,
        ...payload,
      });

      const signature = signHmacSha256(rawBody, this.webhookSecret);
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
        'X-DukaanMitra-Signature': signature,
        'X-DukaanMitra-Timestamp': timestamp,
        'X-DukaanMitra-Workflow': workflowKey,
        'X-Actor-Id': actor.id,
        'X-Actor-Role': actor.role,
      };

      try {
        const res = await this.httpPost(targetUrl, rawBody, headers, this.httpTimeoutMs);
        lastStatusCode = res.status;
        if (res.status >= 200 && res.status < 300) {
          return {
            dispatched: true,
            statusCode: res.status,
            attempts: attempt,
            workflowKey,
            targetUrl,
            idempotencyKey,
            data: res.data,
          };
        }
        lastError = `n8n webhook returned HTTP ${res.status}`;
      } catch (err: any) {
        lastError = err instanceof Error ? err.message : 'Unknown n8n dispatch error';
      }

      if (attempt < maxAttempts) {
        await this.sleep(this.calculateBackoffMs(attempt));
      }
    }

    return {
      dispatched: false,
      statusCode: lastStatusCode,
      attempts: maxAttempts,
      workflowKey,
      targetUrl,
      idempotencyKey,
      error: lastError,
    };
  }
}
