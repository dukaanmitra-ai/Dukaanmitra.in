import Queue from 'bull';
import { BaseEvent, EventType, EventStatus } from './types';
import { EventStore } from './event-store';

export interface IQueue {
  name?: string;
  process(handler: (job: Queue.Job<BaseEvent>) => Promise<void>): void;
  add(data: BaseEvent, opts?: { jobId?: string }): Promise<any>;
  close(): Promise<void>;
}

export class InMemoryQueue implements IQueue {
  private handlers: Array<(job: Queue.Job<BaseEvent>) => Promise<void>> = [];

  constructor(public name: string) {}

  process(handler: (job: Queue.Job<BaseEvent>) => Promise<void>): void {
    this.handlers.push(handler);
  }

  async add(data: BaseEvent, opts?: { jobId?: string }): Promise<any> {
    const job = { id: opts?.jobId || String(Date.now()), data };
    setImmediate(async () => {
      for (const handler of this.handlers) {
        try {
          await handler(job as unknown as Queue.Job<BaseEvent>);
        } catch (err) {
          console.error(`[InMemoryQueue:${this.name}] Handler error:`, err);
        }
      }
    });
    return job;
  }

  async close(): Promise<void> {
    this.handlers = [];
  }
}

export class EventRouter {
  private queues: Map<string, IQueue>;
  private eventStore: EventStore;
  private redisUrl: string;
  private useMemory: boolean = false;
  private queueHealthy: boolean = true;
  private lastQueueError: string | null = null;

  constructor(eventStore: EventStore, redisUrl?: string) {
    this.eventStore = eventStore;
    this.redisUrl = redisUrl || '';
    this.queues = new Map();
    this.initializeQueues();
  }

  private logStructuredError(operation: string, error: unknown, context?: Record<string, unknown>): void {
    console.error(
      JSON.stringify({
        level: 'error',
        component: 'EventRouter',
        operation,
        error: error instanceof Error ? error.message : String(error),
        ...(context ? { context } : {}),
        timestamp: new Date().toISOString(),
      })
    );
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
    const explicitMemory = process.env.QUEUE_MODE === 'memory';

    if (isProd && (explicitMemory || !this.redisUrl || this.redisUrl === 'memory')) {
      const err = new Error(
        'Redis REDIS_URL is required when NODE_ENV=production; in-memory queue fallback is disabled'
      );
      this.queueHealthy = false;
      this.lastQueueError = err.message;
      this.logStructuredError('initializeQueues', err, { redisUrl: this.redisUrl || '<unset>' });
      throw err;
    }

    if (!explicitMemory && (!this.redisUrl || this.redisUrl === 'memory')) {
      const err = new Error(
        'REDIS_URL must be configured unless QUEUE_MODE=memory is explicitly set for local tests'
      );
      this.queueHealthy = false;
      this.lastQueueError = err.message;
      this.logStructuredError('initializeQueues', err);
      throw err;
    }

    this.useMemory = explicitMemory && !isProd;

    for (const name of queueNames) {
      if (this.useMemory) {
        this.queues.set(name, new InMemoryQueue(name));
      } else {
        try {
          const queue = new Queue(name, this.redisUrl, {
            defaultJobOptions: {
              attempts: 3,
              backoff: {
                type: 'exponential',
                delay: 2000,
              },
              removeOnComplete: true,
              removeOnFail: false,
            },
          });
          queue.on('error', (err) => {
            this.queueHealthy = false;
            this.lastQueueError = err instanceof Error ? err.message : String(err);
            this.logStructuredError('redis_queue_error', err, { queue: name });
          });
          queue.on('ready', () => {
            this.queueHealthy = true;
            this.lastQueueError = null;
          });
          this.queues.set(name, queue as unknown as IQueue);
        } catch (err) {
          this.queueHealthy = false;
          this.lastQueueError = err instanceof Error ? err.message : String(err);
          this.logStructuredError('initializeQueues', err, { queue: name });
          throw err;
        }
      }
    }
  }

  async checkHealth(): Promise<{ healthy: boolean; mode: 'memory' | 'redis'; error?: string }> {
    if (this.useMemory) {
      return { healthy: true, mode: 'memory' };
    }
    const sampleQueue = this.queues.values().next().value as unknown as Queue.Queue | undefined;
    if (!sampleQueue || !sampleQueue.client) {
      return { healthy: false, mode: 'redis', error: this.lastQueueError || 'Redis queue client not initialized' };
    }
    try {
      const pong = await sampleQueue.client.ping();
      const ok = pong === 'PONG' && this.queueHealthy;
      return ok
        ? { healthy: true, mode: 'redis' }
        : { healthy: false, mode: 'redis', error: this.lastQueueError || `Unexpected Redis ping response: ${pong}` };
    } catch (err) {
      this.queueHealthy = false;
      const msg = err instanceof Error ? err.message : String(err);
      this.lastQueueError = msg;
      this.logStructuredError('checkHealth', err);
      return { healthy: false, mode: 'redis', error: msg };
    }
  }

  async route(event: BaseEvent): Promise<void> {
    const savedEvent = await this.eventStore.save(event);

    switch (event.type) {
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

      default:
        console.warn(`No route defined for event type: ${event.type}`);
    }
  }

  async enqueue(queueName: string, event: BaseEvent): Promise<void> {
    const queue = this.queues.get(queueName);
    if (!queue) {
      throw new Error(`Queue ${queueName} not found`);
    }

    try {
      await queue.add(event, {
        jobId: event.id,
      });
    } catch (err) {
      this.queueHealthy = false;
      this.lastQueueError = err instanceof Error ? err.message : String(err);
      this.logStructuredError('enqueue', err, { queue: queueName, eventId: event.id, eventType: event.type });
      if (event.id) {
        try {
          await this.eventStore.updateStatus(event.id, EventStatus.FAILED);
        } catch {
          // Already logged by EventStore
        }
      }
      throw err;
    }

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