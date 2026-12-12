import Queue from 'bull';
import { BaseEvent, EventType, EventStatus } from './types';
import { EventStore } from './event-store';
import { AppError } from '../../api/middleware/error-handler';
import {
  ConfigurationError,
  isExplicitMemoryQueueEnabled,
  isValidPostgresUrl,
} from '../config/runtime-config';

export interface IQueue {
  name?: string;
  process(handler: (job: Queue.Job<BaseEvent>) => Promise<void>): void;
  add(data: BaseEvent, opts?: { jobId?: string }): Promise<any>;
  close(): Promise<void>;
}

export interface InMemoryQueueOptions {
  maxAttempts?: number;
  baseDelayMs?: number;
  onJobFailed?: (
    event: BaseEvent,
    error: Error,
    attempts: number,
    queueName: string
  ) => Promise<void> | void;
}

export interface QueueStatusSnapshot {
  mode: 'memory' | 'redis' | 'postgres';
  redisConfigured: boolean;
  fallbackActive: boolean;
  lastRedisError?: string;
  lastRedisErrorAt?: string;
  queues: string[];
}

/**
 * Non-production development queue. Only permitted when NODE_ENV !== 'production'
 * and an explicit non-production memory flag is enabled.
 */
export class InMemoryQueue implements IQueue {
  private handlers: Array<(job: Queue.Job<BaseEvent>) => Promise<void>> = [];
  private readonly maxAttempts: number;
  private readonly baseDelayMs: number;
  private readonly onJobFailed?: InMemoryQueueOptions['onJobFailed'];
  private closed = false;

  constructor(public name: string, options: InMemoryQueueOptions = {}) {
    this.maxAttempts = options.maxAttempts ?? 3;
    this.baseDelayMs = options.baseDelayMs ?? (Number(process.env.IN_MEMORY_QUEUE_RETRY_DELAY_MS) || 500);
    this.onJobFailed = options.onJobFailed;
  }

  process(handler: (job: Queue.Job<BaseEvent>) => Promise<void>): void {
    this.handlers.push(handler);
  }

  async add(data: BaseEvent, opts?: { jobId?: string }): Promise<any> {
    const job = { id: opts?.jobId || String(Date.now()), data };
    setImmediate(async () => {
      for (const handler of this.handlers) {
        let attempt = 0;
        let lastError: Error | null = null;

        while (attempt < this.maxAttempts && !this.closed) {
          attempt += 1;
          try {
            await handler({
              ...job,
              attemptsMade: attempt - 1,
            } as unknown as Queue.Job<BaseEvent>);
            lastError = null;
            break;
          } catch (err) {
            lastError = err instanceof Error ? err : new Error(String(err));
            console.warn(
              JSON.stringify({
                level: 'warn',
                component: 'InMemoryQueue',
                queue: this.name,
                eventId: data.id,
                attempt,
                maxAttempts: this.maxAttempts,
                error: lastError.message,
                timestamp: new Date().toISOString(),
              })
            );

            if (attempt < this.maxAttempts && !this.closed) {
              const delayMs = this.baseDelayMs * Math.pow(2, attempt - 1);
              await new Promise((resolve) => setTimeout(resolve, delayMs));
            }
          }
        }

        if (lastError) {
          console.error(
            JSON.stringify({
              level: 'error',
              component: 'InMemoryQueue',
              queue: this.name,
              eventId: data.id,
              attempts: attempt,
              error: lastError.message,
              timestamp: new Date().toISOString(),
            })
          );
          if (this.onJobFailed) {
            try {
              await this.onJobFailed(data, lastError, attempt, this.name);
            } catch (cbErr) {
              console.error(`[InMemoryQueue:${this.name}] Failure callback error:`, cbErr);
            }
          }
        }
      }
    });
    return job;
  }

  async close(): Promise<void> {
    this.closed = true;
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

export interface EventRouterOptions {
  allowMemoryQueue?: boolean;
  maxAttempts?: number;
  retryBaseDelayMs?: number;
}

export class EventRouter {
  private queues: Map<string, IQueue>;
  private eventStore: EventStore;
  private redisUrl?: string;
  private allowMemoryQueue: boolean;
  private readonly maxAttempts: number;
  private readonly retryBaseDelayMs: number;
  private queueMode: 'memory' | 'redis' | 'postgres' = 'memory';
  private redisConfigured = false;
  private fallbackActive = false;
  private lastRedisError?: string;
  private lastRedisErrorAt?: string;
  private lastRedisWarnTime = 0;

  constructor(eventStore: EventStore, redisUrl?: string, options: EventRouterOptions = {}) {
    this.eventStore = eventStore;
    this.redisUrl = redisUrl?.trim() || undefined;
    this.allowMemoryQueue = Boolean(options.allowMemoryQueue);
    this.maxAttempts = options.maxAttempts ?? 3;
    this.retryBaseDelayMs =
      options.retryBaseDelayMs ?? (Number(process.env.IN_MEMORY_QUEUE_RETRY_DELAY_MS) || 500);
    this.queues = new Map();
    this.initializeQueues();
  }

  private createMemoryQueue(name: string): InMemoryQueue {
    return new InMemoryQueue(name, {
      maxAttempts: this.maxAttempts,
      baseDelayMs: this.retryBaseDelayMs,
      onJobFailed: async (event, error, attempts, queueName) => {
        if (event.id) {
          await this.eventStore.markFailed(event.id, {
            error: error.message,
            attempts,
            queue: queueName,
          });
        }
      },
    });
  }

  private recordRedisWarning(queueName: string, err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    const now = Date.now();
    this.fallbackActive = true;
    this.lastRedisError = message;
    this.lastRedisErrorAt = new Date(now).toISOString();

    // Throttle repetitive Redis connection warning logs to once per 30s
    if (now - this.lastRedisWarnTime > 30_000) {
      this.lastRedisWarnTime = now;
      console.warn(
        JSON.stringify({
          level: 'warn',
          component: 'EventRouter',
          queue: queueName,
          message: 'Redis queue error detected; fallback visibility active',
          error: message,
          timestamp: this.lastRedisErrorAt,
        })
      );
    }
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

    this.redisConfigured = hasValidRedis;
    this.queueMode = useMemory ? 'memory' : hasValidRedis ? 'redis' : 'postgres';

    for (const name of queueNames) {
      if (useMemory) {
        this.queues.set(name, this.createMemoryQueue(name));
      } else if (hasValidRedis && this.redisUrl) {
        const queue = new Queue(name, this.redisUrl, {
          defaultJobOptions: {
            attempts: this.maxAttempts,
            backoff: {
              type: 'exponential',
              delay: 2000,
            },
            removeOnComplete: true,
            removeOnFail: false,
          },
        });
        queue.on('error', (err) => {
          this.recordRedisWarning(name, err);
        });
        queue.on('failed', async (job, err) => {
          const maxAttempts = job.opts?.attempts ?? this.maxAttempts;
          if (job.attemptsMade >= maxAttempts && job.data?.id) {
            await this.eventStore.markFailed(job.data.id, {
              error: err?.message || String(err),
              attempts: job.attemptsMade,
              queue: name,
            });
          }
        });
        this.queues.set(name, queue as unknown as IQueue);
      } else {
        this.queues.set(name, new PostgresEventQueue(name, this.eventStore));
      }
    }
  }

  getQueueStatus(): QueueStatusSnapshot {
    return {
      mode: this.queueMode,
      redisConfigured: this.redisConfigured,
      fallbackActive: this.fallbackActive,
      ...(this.lastRedisError ? { lastRedisError: this.lastRedisError } : {}),
      ...(this.lastRedisErrorAt ? { lastRedisErrorAt: this.lastRedisErrorAt } : {}),
      queues: Array.from(this.queues.keys()),
    };
  }

  getEventStore(): EventStore {
    return this.eventStore;
  }

  async route(event: BaseEvent): Promise<BaseEvent> {
    const { event: savedEvent, duplicate } = await this.eventStore.saveWithIdempotency(event);
    if (duplicate) {
      return savedEvent;
    }

    await this.dispatchInternal(savedEvent);
    return savedEvent;
  }

  async replayEvent(eventId: string): Promise<BaseEvent> {
    const existing = await this.eventStore.getById(eventId);
    if (!existing) {
      throw new AppError(404, 'EVENT_NOT_FOUND', `Event ${eventId} not found`);
    }
    if (existing.status !== EventStatus.FAILED) {
      throw new AppError(
        409,
        'EVENT_NOT_FAILED',
        `Event ${eventId} is in ${existing.status} state and cannot be replayed`
      );
    }

    const replayCount =
      typeof existing.metadata?.replayCount === 'number'
        ? existing.metadata.replayCount + 1
        : 1;
    const replayedAt = new Date().toISOString();

    await this.eventStore.updateStatus(eventId, EventStatus.PENDING, {
      replayCount,
      replayedAt,
    });

    const refreshed: BaseEvent = {
      ...existing,
      status: EventStatus.PENDING,
      metadata: {
        ...(existing.metadata || {}),
        replayCount,
        replayedAt,
      },
    };

    await this.dispatchInternal(refreshed);
    return refreshed;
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
        break;

      case EventType.ONBOARD_START:
        await this.enqueue('onboarding_agent', savedEvent);
        break;

      case EventType.STORE_ONBOARDED:
        await this.enqueue('inventory_agent', savedEvent); // seed template inventory
        await this.enqueue('reply_generator', savedEvent);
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
