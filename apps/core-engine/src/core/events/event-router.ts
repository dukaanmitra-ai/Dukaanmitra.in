import Queue from 'bull';
import { BaseEvent, EventType, EventStatus } from './types';
import { EventStore } from './event-store';
import { AppError } from '../../api/middleware/error-handler';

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
  mode: 'memory' | 'redis';
  redisConfigured: boolean;
  fallbackActive: boolean;
  lastRedisError?: string;
  lastRedisErrorAt?: string;
  queues: string[];
}

export interface EventRouterOptions {
  maxAttempts?: number;
  retryBaseDelayMs?: number;
}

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

export class EventRouter {
  private queues: Map<string, IQueue>;
  private eventStore: EventStore;
  private redisUrl: string;
  private readonly maxAttempts: number;
  private readonly retryBaseDelayMs: number;
  private queueMode: 'memory' | 'redis' = 'memory';
  private redisConfigured = false;
  private fallbackActive = false;
  private lastRedisError?: string;
  private lastRedisErrorAt?: string;
  private lastRedisWarnTime = 0;

  constructor(eventStore: EventStore, redisUrl: string, options: EventRouterOptions = {}) {
    this.eventStore = eventStore;
    this.redisUrl = redisUrl;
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

    const useMemory = !this.redisUrl || this.redisUrl === 'memory' || process.env.QUEUE_MODE === 'memory';
    this.redisConfigured = !useMemory;
    this.queueMode = useMemory ? 'memory' : 'redis';

    for (const name of queueNames) {
      if (useMemory) {
        this.queues.set(name, this.createMemoryQueue(name));
      } else {
        try {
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
        } catch (err) {
          this.recordRedisWarning(name, err);
          this.queueMode = 'memory';
          this.queues.set(name, this.createMemoryQueue(name));
        }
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
    const savedEvent = await this.eventStore.save(event);
    await this.dispatch(savedEvent);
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

    await this.dispatch(refreshed);
    return refreshed;
  }

  private async dispatch(savedEvent: BaseEvent): Promise<void> {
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
        // media goes to OCR (documents/bills) and vision (shelf/product photos) in parallel
        await this.enqueue('ocr_agent', savedEvent);
        await this.enqueue('vision_agent', savedEvent);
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