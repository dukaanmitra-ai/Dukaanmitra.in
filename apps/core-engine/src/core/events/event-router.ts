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

export type QueueMode = 'redis' | 'memory';

export class EventRouter {
  private queues: Map<string, IQueue>;
  private eventStore: EventStore;
  private redisUrl: string;
  private queueMode: QueueMode;

  constructor(eventStore: EventStore, redisUrl?: string, queueMode?: QueueMode) {
    this.eventStore = eventStore;
    const configuredMode = queueMode || (process.env.QUEUE_MODE as QueueMode) || 'redis';
    this.queueMode = configuredMode === 'memory' ? 'memory' : 'redis';
    this.redisUrl = redisUrl || process.env.REDIS_URL || 'redis://localhost:6379';
    if (this.redisUrl === 'memory') {
      this.queueMode = 'memory';
    }
    this.queues = new Map();
    this.initializeQueues();
  }

  getQueueMode(): QueueMode {
    return this.queueMode;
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
      // Canonical ledger & approval workflow events
      'ledger_workflow',
    ];

    const useMemory = this.queueMode === 'memory';

    for (const name of queueNames) {
      if (useMemory) {
        this.queues.set(name, new InMemoryQueue(name));
      } else {
        const queue = new Queue(name, this.redisUrl, {
          defaultJobOptions: {
            attempts: 5,
            backoff: {
              type: 'exponential',
              delay: 2000,
            },
            removeOnComplete: 100,
            removeOnFail: false,
          },
        });
        queue.on('error', (err) => {
          console.error(`[BullQueue:${name}] Redis connection error:`, err.message);
        });
        this.queues.set(name, queue as unknown as IQueue);
      }
    }
  }

  async route(event: BaseEvent): Promise<BaseEvent> {
    const savedEvent = await this.eventStore.save(event);
    await this.dispatchSavedEvent(savedEvent);
    return savedEvent;
  }

  private async dispatchSavedEvent(savedEvent: BaseEvent): Promise<void> {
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

      case EventType.LEDGER_ENTRY_COMMITTED:
      case EventType.APPROVAL_RECORDED:
        await this.enqueue('ledger_workflow', savedEvent);
        break;

      default:
        console.warn(`No route defined for event type: ${savedEvent.type}`);
    }
  }

  /**
   * Re-enqueues any PENDING or PROCESSING events from durable EventStore after restart.
   * Uses jobId = event.id so Bull deduplicates already-queued jobs in Redis.
   */
  async recoverPendingEvents(): Promise<number> {
    const pending = await this.eventStore.getPendingOrProcessing();
    for (const evt of pending) {
      await this.dispatchSavedEvent(evt);
    }
    return pending.length;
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
    await Promise.all(
      Array.from(this.queues.values()).map((queue) =>
        Promise.race([
          queue.close().catch(() => undefined),
          new Promise<void>((resolve) => setTimeout(resolve, 300)),
        ])
      )
    );
  }
}