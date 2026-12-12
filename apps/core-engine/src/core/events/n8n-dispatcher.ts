import crypto from 'crypto';
import axios, { AxiosInstance } from 'axios';
import { BaseEvent, EventStatus } from './types';
import { EventStore } from './event-store';

export interface DeadLetterEntry {
  eventId: string;
  correlationId?: string;
  webhookUrl: string;
  payload: Record<string, any>;
  attempts: number;
  lastError: string;
  failedAt: Date;
}

export interface N8nDispatcherOptions {
  webhookUrl?: string;
  webhookSecret?: string;
  maxRetries?: number;
  retryDelayMs?: number;
  httpClient?: Pick<AxiosInstance, 'post'>;
}

const ROLE_ALLOWED_SCOPES: Record<string, Set<string>> = {
  super_admin: new Set(['finance', 'accounting', 'mrr_followup', 'onboarding', 'fulfillment', 'sales', 'consumer', 'general']),
  finance: new Set(['finance', 'accounting', 'mrr_followup', 'general']),
  sales_rep: new Set(['onboarding', 'sales', 'general']),
  delivery_lead: new Set(['fulfillment', 'general']),
  client: new Set(['consumer', 'general']),
  owner: new Set(['finance', 'accounting', 'mrr_followup', 'onboarding', 'fulfillment', 'sales', 'consumer', 'general']),
  manager: new Set(['finance', 'accounting', 'mrr_followup', 'fulfillment', 'general']),
};

export function isWebhookAllowedForRole(role: string | undefined, scope: string | undefined): boolean {
  const normRole = (role || 'client').toLowerCase().trim();
  const normScope = (scope || 'general').toLowerCase().trim();
  const allowed = ROLE_ALLOWED_SCOPES[normRole];
  if (!allowed) return false;
  return allowed.has(normScope);
}

export function signN8nPayload(rawBody: string | Buffer, secret: string): string {
  const hmac = crypto.createHmac('sha256', secret);
  hmac.update(rawBody);
  return `sha256=${hmac.digest('hex')}`;
}

export function verifyN8nSignature(
  rawBody: string | Buffer,
  signatureHeader: string | undefined,
  secret: string
): boolean {
  if (!signatureHeader || !secret) return false;
  const normalized = signatureHeader.startsWith('sha256=')
    ? signatureHeader.slice('sha256='.length).trim()
    : signatureHeader.trim();

  if (!normalized) return false;

  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const providedBuf = Buffer.from(normalized, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');

  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }

  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

export class N8nDispatcher {
  private eventStore: EventStore;
  private webhookUrl: string;
  private webhookSecret: string;
  private maxRetries: number;
  private retryDelayMs: number;
  private httpClient: Pick<AxiosInstance, 'post'>;
  private deadLetterQueue: DeadLetterEntry[] = [];

  constructor(eventStore: EventStore, options: N8nDispatcherOptions = {}) {
    this.eventStore = eventStore;
    this.webhookUrl = options.webhookUrl ?? process.env.N8N_WEBHOOK_URL ?? '';
    this.webhookSecret = options.webhookSecret ?? process.env.N8N_WEBHOOK_SECRET ?? '';
    this.maxRetries = options.maxRetries ?? 3;
    this.retryDelayMs = options.retryDelayMs ?? 100;
    this.httpClient = options.httpClient ?? axios;
  }

  getDeadLetters(): DeadLetterEntry[] {
    return [...this.deadLetterQueue];
  }

  async dispatch(event: BaseEvent): Promise<{ delivered: boolean; attempts: number; signature: string }> {
    const targetUrl = (event.payload?.webhookUrl as string) || this.webhookUrl;
    const role = (event.metadata?.role as string) || 'client';
    const scope = (event.payload?.scope as string) || this.inferScope(event.type);

    if (!isWebhookAllowedForRole(role, scope)) {
      if (event.id) {
        await this.eventStore.updateStatus(event.id, EventStatus.FAILED);
      }
      throw new Error(`RBAC Denied: role '${role}' is not permitted to dispatch n8n webhook for scope '${scope}'`);
    }

    const correlationId = event.metadata?.correlationId || `corr_${Date.now()}`;
    const recursionDepth = Number(event.metadata?.recursionDepth ?? 1);
    const visitedNodes = Array.isArray(event.metadata?.visitedNodes) ? event.metadata!.visitedNodes : [];

    const envelope = {
      eventId: event.id,
      type: event.type,
      source: event.source,
      tenantId: event.metadata?.tenantId || event.payload?.tenantId || 'default',
      role,
      scope,
      correlationId,
      recursionDepth,
      visitedNodes,
      payload: event.payload,
      dispatchedAt: new Date().toISOString(),
    };

    const rawBody = JSON.stringify(envelope);
    const secret = this.webhookSecret || process.env.N8N_WEBHOOK_SECRET || 'dev-n8n-webhook-secret';
    const signature = signN8nPayload(rawBody, secret);

    if (!targetUrl) {
      // No webhook URL configured in local dev: mark completed without external call
      if (event.id) {
        await this.eventStore.updateStatus(event.id, EventStatus.COMPLETED);
      }
      return { delivered: false, attempts: 0, signature };
    }

    let lastError = 'Unknown dispatch error';
    for (let attempt = 1; attempt <= this.maxRetries; attempt++) {
      try {
        await this.httpClient.post(targetUrl, envelope, {
          headers: {
            'Content-Type': 'application/json',
            'X-DukaanMitra-Signature': signature,
            'X-N8N-Signature': signature,
            'X-Correlation-Id': correlationId,
            'X-Recursion-Depth': String(recursionDepth),
          },
          timeout: 10000,
        });

        if (event.id) {
          await this.eventStore.updateStatus(event.id, EventStatus.COMPLETED);
        }
        return { delivered: true, attempts: attempt, signature };
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
        if (attempt < this.maxRetries && this.retryDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, this.retryDelayMs * attempt));
        }
      }
    }

    // Exhausted retries -> dead-letter queue + mark event FAILED
    this.deadLetterQueue.push({
      eventId: event.id || 'unknown',
      correlationId,
      webhookUrl: targetUrl,
      payload: envelope,
      attempts: this.maxRetries,
      lastError,
      failedAt: new Date(),
    });

    if (event.id) {
      await this.eventStore.updateStatus(event.id, EventStatus.FAILED);
    }

    return { delivered: false, attempts: this.maxRetries, signature };
  }

  private inferScope(eventType: string): string {
    switch (eventType) {
      case 'LEDGER_PROPOSAL_APPROVED':
      case 'MRR_FORECAST_VARIANCE':
        return 'finance';
      case 'ONBOARD_START':
      case 'STORE_ONBOARDED':
        return 'onboarding';
      case 'STOCK_MOVED':
      case 'INVENTORY_INTENT':
        return 'fulfillment';
      default:
        return 'general';
    }
  }
}
