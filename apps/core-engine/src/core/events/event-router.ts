import Queue from 'bull';
import {
  advanceGuardContext,
  createGuardContext,
  evaluateGuard,
  logGuardAudit,
  type ExecutionGuardContext,
} from '@dukaanmitra/workflow-guard';
import { BaseEvent, EventType, EventStatus } from './types';
import { EventStore } from './event-store';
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

/**
 * Non-production development queue. Only permitted when NODE_ENV !== 'production'
 * and an explicit non-production memory flag is enabled.
 */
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
}

export class EventRouter {
  private queues: Map<string, IQueue>;
  private eventStore: EventStore;
  private redisUrl?: string;
  private allowMemoryQueue: boolean;

  constructor(eventStore: EventStore, redisUrl?: string, options: EventRouterOptions = {}) {
    this.eventStore = eventStore;
    this.redisUrl = redisUrl?.trim() || undefined;
    this.allowMemoryQueue = Boolean(options.allowMemoryQueue);
    this.queues = new Map();
    this.initializeQueues();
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

    for (const name of queueNames) {
      if (useMemory) {
        this.queues.set(name, new InMemoryQueue(name));
      } else if (hasValidRedis && this.redisUrl) {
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
          console.error(`[EventRouter:${name}] Redis queue error:`, err.message);
        });
        this.queues.set(name, queue as unknown as IQueue);
      } else {
        this.queues.set(name, new PostgresEventQueue(name, this.eventStore));
      }
    }
  }

  async route(event: BaseEvent): Promise<BaseEvent> {
    const normalizedGuard = createGuardContext(event.guardContext, { mode: 'event' });
    const eventNodeSignature = `event:${event.type}`;
    const routeDecision = evaluateGuard(normalizedGuard, eventNodeSignature, { mode: 'event' });

    if (!routeDecision.allowed) {
      if (routeDecision.auditEvent) {
        logGuardAudit(routeDecision.auditEvent);
      }
      const failedEvent: BaseEvent = {
        ...event,
        guardContext: routeDecision.context,
        status: EventStatus.FAILED,
        metadata: {
          ...(event.metadata || {}),
          guardBlocked: true,
          guardReason: routeDecision.reason,
          guardAudit: routeDecision.auditEvent,
        },
      };
      if (event.id) {
        await this.eventStore.updateStatus(event.id, EventStatus.FAILED);
        return failedEvent;
      }
      const savedFailed = await this.eventStore.save(failedEvent);
      savedFailed.guardContext = routeDecision.context;
      return savedFailed;
    }

    const eventWithGuard: BaseEvent = {
      ...event,
      guardContext: routeDecision.context,
    };

    const { event: savedEvent, duplicate } = await this.eventStore.saveWithIdempotency(eventWithGuard);
    savedEvent.guardContext = routeDecision.context;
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

    const baseGuard = createGuardContext(event.guardContext, { mode: 'event' });
    const queueNodeSignature = `queue:${queueName}`;
    const enqueueDecision = evaluateGuard(baseGuard, queueNodeSignature, { mode: 'event' });

    if (!enqueueDecision.allowed) {
      if (enqueueDecision.auditEvent) {
        logGuardAudit(enqueueDecision.auditEvent);
      }
      if (event.id) {
        await this.eventStore.updateStatus(event.id, EventStatus.FAILED);
      }
      return;
    }

    const nextGuard: ExecutionGuardContext = advanceGuardContext(
      enqueueDecision.context,
      `event:${event.type}`,
      {
        causationId: event.id ?? enqueueDecision.context.causationId,
        mode: 'event',
        additionalNodes: [queueNodeSignature],
      },
    );

    const queuedEvent: BaseEvent = {
      ...event,
      guardContext: nextGuard,
    };

    await queue.add(queuedEvent, {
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
