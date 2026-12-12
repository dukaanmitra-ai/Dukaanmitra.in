import crypto from 'crypto';
import axios from 'axios';
import Queue from 'bull';
import { BaseEvent, EventType, EventStatus } from './types';
import { EventStore } from './event-store';
import {
  ConfigurationError,
  isExplicitMemoryQueueEnabled,
  isValidPostgresUrl,
} from '../config/runtime-config';

export interface N8nWebhookOptions {
  webhookUrl?: string;
  webhookSecret?: string;
  maxAttempts?: number;
  backoffDelayMs?: number;
  timeoutMs?: number;
  httpPost?: (
    url: string,
    rawBody: string,
    headers: Record<string, string>,
    timeoutMs: number
  ) => Promise<{ status: number; data?: unknown }>;
}

export function signN8nPayload(rawBody: string, secret: string): string {
  const digest = crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
  return `sha256=${digest}`;
}

export interface IQueue {
  name?: string;
  process(handler: (job: Queue.Job<BaseEvent>) => Promise<void>): void;
  add(data: BaseEvent, opts?: { jobId?: string; attempts?: number; backoff?: { type: string; delay: number } }): Promise<any>;
  close(): Promise<void>;
}

/**
 * Non-production development queue. Only permitted when NODE_ENV !== 'production'
 * and an explicit non-production memory flag is enabled.
 */
export class InMemoryQueue implements IQueue {
  private handlers: Array<(job: Queue.Job<BaseEvent>) => Promise<void>> = [];
  private timers: Set<NodeJS.Timeout> = new Set();

  constructor(
    public name: string,
    private defaultAttempts: number = 3,
    private defaultBackoffMs: number = 2000
  ) {}

  process(handler: (job: Queue.Job<BaseEvent>) => Promise<void>): void {
    this.handlers.push(handler);
  }

  async add(
    data: BaseEvent,
    opts?: { jobId?: string; attempts?: number; backoff?: { type: string; delay: number } }
  ): Promise<any> {
    const maxAttempts = opts?.attempts ?? this.defaultAttempts;
    const baseDelay = opts?.backoff?.delay ?? this.defaultBackoffMs;
    const job = { id: opts?.jobId || String(Date.now()), data, attemptsMade: 0 };

    const runHandler = async (handler: (job: Queue.Job<BaseEvent>) => Promise<void>, attempt: number) => {
      job.attemptsMade = attempt;
      try {
        await handler(job as unknown as Queue.Job<BaseEvent>);
      } catch (err) {
        if (attempt + 1 < maxAttempts) {
          const delay = baseDelay * Math.pow(2, attempt);
          const timer = setTimeout(() => {
            this.timers.delete(timer);
            void runHandler(handler, attempt + 1);
          }, delay);
          this.timers.add(timer);
        } else {
          console.error(`[InMemoryQueue:${this.name}] Handler failed after ${attempt + 1} attempts:`, err);
        }
      }
    };

    setImmediate(() => {
      for (const handler of this.handlers) {
        void runHandler(handler, 0);
      }
    });
    return job;
  }

  async close(): Promise<void> {
    for (const timer of this.timers) {
      clearTimeout(timer);
    }
    this.timers.clear();
    this.handlers = [];
  }
}

/**
 * PostgreSQL-backed internal agent dispatcher queue for environments that
 * persist events in PostgreSQL without running a separate Redis cluster.
 * Events are already durably persisted in EventStore before dispatch; handler
 * failures update the durable Event status to FAILED instead of dropping silently.
 */
export class PostgresEventQueue implements IQueue {
  private handlers: Array<(job: Queue.Job<BaseEvent>) => Promise<void>> = [];

  constructor(public name: string, private eventStore: EventStore) {}

  process(handler: (job: Queue.Job<BaseEvent>) => Promise<void>): void {
    this.handlers.push(handler);
  }

  async add(data: BaseEvent, opts?: { jobId?: string }): Promise<any> {
    const job = { id: opts?.jobId || data.id || String(Date.now()), data };
    setImmediate(async () => {
      for (const handler of this.handlers) {
        try {
          await handler(job as unknown as Queue.Job<BaseEvent>);
        } catch (err) {
          console.error(`[PostgresEventQueue:${this.name}] Handler error:`, err);
          if (data.id) {
            await this.eventStore.updateStatus(data.id, EventStatus.FAILED).catch(() => {});
          }
        }
      }
    });
    return job;
  }

  async close(): Promise<void> {
    this.handlers = [];
  }
}

export interface EventRouterOptions extends N8nWebhookOptions {
  allowMemoryQueue?: boolean;
}

export class EventRouter {
  private queues: Map<string, IQueue>;
  private eventStore: EventStore;
  private redisUrl?: string;
  private allowMemoryQueue: boolean;
  private n8nOptions: N8nWebhookOptions;

  constructor(eventStore: EventStore, redisUrl?: string, options: EventRouterOptions = {}) {
    this.eventStore = eventStore;
    this.redisUrl = redisUrl?.trim() || undefined;
    this.allowMemoryQueue = Boolean(options.allowMemoryQueue);
    this.n8nOptions = options;
    this.queues = new Map();
    this.initializeQueues();
    this.registerN8nWebhookWorker();
  }

  private initializeQueues() {
    const queueNames = [
      'bill_parser',
      'customer_intelligence',
      'reply_generator',
      'whatsapp_sender',
      // Multi-modal capture agents (voice / photo / OCR / detection)
      'voice_agent',
      'ocr_agent',
      'vision_agent',
      // Business management agents
      'inventory_agent',
      'onboarding_agent',
      'knowledge_agent',
      // External workflow automation (n8n signed webhooks)
      'n8n_webhook',
    ];

    const isProd = process.env.NODE_ENV === 'production';
    const wantsMemory =
      this.allowMemoryQueue ||
      this.redisUrl === 'memory' ||
      isExplicitMemoryQueueEnabled();

    if (isProd && wantsMemory) {
      throw new ConfigurationError(
        'InMemoryQueue is forbidden in production (NODE_ENV=production). Provide a valid DATABASE_URL (and optionally REDIS_URL).'
      );
    }

    const hasValidRedis = Boolean(this.redisUrl && this.redisUrl !== 'memory');
    const useMemory = !isProd && wantsMemory && !hasValidRedis;

    if (!useMemory && !hasValidRedis && !isValidPostgresUrl(process.env.DATABASE_URL)) {
      throw new ConfigurationError(
        'EventRouter requires a valid DATABASE_URL or REDIS_URL. Set ALLOW_IN_MEMORY_DEV=true only in non-production development.'
      );
    }

    const maxAttempts = this.n8nOptions.maxAttempts ?? 3;
    const backoffDelayMs = this.n8nOptions.backoffDelayMs ?? 2000;

    for (const name of queueNames) {
      if (useMemory) {
        this.queues.set(name, new InMemoryQueue(name, maxAttempts, backoffDelayMs));
      } else if (hasValidRedis && this.redisUrl) {
        const queue = new Queue(name, this.redisUrl, {
          defaultJobOptions: {
            attempts: maxAttempts,
            backoff: {
              type: 'exponential',
              delay: backoffDelayMs,
            },
            removeOnComplete: true,
            removeOnFail: false,
          },
        });
        queue.on('error', (err) => {
          console.error(`[EventRouter:${name}] Redis queue error:`, err.message);
        });
        this.queues.set(name, queue as unknown as IQueue);
      } else {
        this.queues.set(name, new PostgresEventQueue(name, this.eventStore));
      }
    }
  }

  private registerN8nWebhookWorker() {
    const n8nQueue = this.queues.get('n8n_webhook');
    if (!n8nQueue) return;

    n8nQueue.process(async (job) => {
      const targetUrl = (this.n8nOptions.webhookUrl ?? process.env.N8N_WEBHOOK_URL ?? '').trim();
      if (!targetUrl) {
        return;
      }

      const secret =
        this.n8nOptions.webhookSecret ??
        process.env.N8N_WEBHOOK_SECRET ??
        process.env.APP_SECRET ??
        'dev-only-change-me';
      const timeoutMs = this.n8nOptions.timeoutMs ?? Number(process.env.N8N_WEBHOOK_TIMEOUT_MS || 10000);
      const event = job.data;
      const idempotencyKey = event.id || String(job.id);

      const envelope = {
        eventId: idempotencyKey,
        eventType: event.type,
        source: event.source,
        payload: event.payload,
        metadata: event.metadata ?? {},
        timestamp: event.createdAt ? new Date(event.createdAt).toISOString() : new Date().toISOString(),
      };
      const rawBody = JSON.stringify(envelope);
      const signature = signN8nPayload(rawBody, secret);

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-DukaanMitra-Signature': signature,
        'X-Idempotency-Key': idempotencyKey,
        'X-Event-Type': event.type,
      };

      const postFn =
        this.n8nOptions.httpPost ??
        (async (url: string, body: string, hdrs: Record<string, string>, timeout: number) => {
          const response = await axios.post(url, body, {
            headers: hdrs,
            timeout,
            validateStatus: () => true,
          });
          return { status: response.status, data: response.data };
        });

      const res = await postFn(targetUrl, rawBody, headers, timeoutMs);
      if (res.status >= 500) {
        throw new Error(`n8n webhook returned retryable HTTP ${res.status}`);
      }
      if (res.status < 200 || res.status >= 300) {
        throw new Error(`n8n webhook delivery failed with HTTP ${res.status}`);
      }
    });
  }

  async route(event: BaseEvent): Promise<BaseEvent> {
    const { event: savedEvent, duplicate } = await this.eventStore.saveWithIdempotency(event);
    if (duplicate) {
      return savedEvent;
    }

    await this.dispatchInternal(savedEvent);
    return savedEvent;
  }

  /**
   * Routes an already-persisted event to internal agent queues without
   * creating a duplicate Event row.
   */
  async dispatchInternal(savedEvent: BaseEvent): Promise<void> {
    switch (savedEvent.type) {
      case EventType.WHATSAPP_MESSAGE_RECEIVED:
        await this.enqueue('bill_parser', savedEvent);
        break;

      case EventType.BILL_PARSED:
        await this.enqueue('customer_intelligence', savedEvent);
        break;

      case EventType.CUSTOMER_UPDATED:
        await this.enqueue('reply_generator', savedEvent);
        break;

      case EventType.OUTBOUND_MESSAGE_READY:
        await this.enqueue('whatsapp_sender', savedEvent);
        break;

      case EventType.SALE_ADD:
        await this.enqueue('customer_intelligence', savedEvent);
        await this.enqueue('n8n_webhook', savedEvent);
        break;

      // Multi-modal capture channels (voice / photo / OCR / vision)
      case EventType.VOICE_TRANSCRIBED:
        await this.enqueue('bill_parser', savedEvent);
        break;

      case EventType.MEDIA_RECEIVED:
        if (savedEvent.payload?.kind === 'audio') {
          await this.enqueue('voice_agent', savedEvent);
        } else {
          // image media goes to OCR (documents/bills) and vision (shelf/product photos) in parallel
          await this.enqueue('ocr_agent', savedEvent);
          await this.enqueue('vision_agent', savedEvent);
        }
        break;

      case EventType.OCR_COMPLETED:
        await this.enqueue('inventory_agent', savedEvent);
        break;

      case EventType.DETECTION_COMPLETED:
        await this.enqueue('inventory_agent', savedEvent);
        break;

      // Inventory & onboarding workflows
      case EventType.INVENTORY_INTENT:
        await this.enqueue('inventory_agent', savedEvent);
        break;

      case EventType.STOCK_MOVED:
        await this.enqueue('reply_generator', savedEvent);
        await this.enqueue('n8n_webhook', savedEvent);
        break;

      case EventType.ONBOARD_START:
        await this.enqueue('onboarding_agent', savedEvent);
        break;

      case EventType.STORE_ONBOARDED:
        await this.enqueue('inventory_agent', savedEvent); // seed template inventory
        await this.enqueue('reply_generator', savedEvent);
        await this.enqueue('n8n_webhook', savedEvent);
        break;

      case EventType.KNOWLEDGE_CAPTURED:
        await this.enqueue('knowledge_agent', savedEvent);
        break;

      // Outbox-driven n8n automation events (handled by WorkflowOutbox / OutboxWorker)
      case EventType.KHATA_PARSED:
      case EventType.MERCHANT_ONBOARDING_HANDOFF:
      case EventType.DELIVERY_STATUS_UPDATED:
      case EventType.MRR_REPORT_SCHEDULED:
      case EventType.APPROVAL_REQUIRED:
      case EventType.APPROVAL_RESOLVED:
        break;

      default:
        console.warn(`No route defined for event type: ${savedEvent.type}`);
    }
  }

  async enqueue(queueName: string, event: BaseEvent): Promise<void> {
    const queue = this.queues.get(queueName);
    if (!queue) {
      throw new Error(`Queue ${queueName} not found`);
    }

    await queue.add(event, {
      jobId: event.id,
    });

    if (event.id) {
      await this.eventStore.updateStatus(event.id, EventStatus.PROCESSING);
    }
  }

  getQueue(name: string): IQueue | undefined {
    return this.queues.get(name);
  }

  async close(): Promise<void> {
    for (const queue of this.queues.values()) {
      await queue.close();
    }
  }
}
