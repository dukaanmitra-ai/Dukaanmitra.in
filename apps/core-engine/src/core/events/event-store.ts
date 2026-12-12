import { PrismaClient } from '@prisma/client';
import { BaseEvent, EventStatus } from './types';
import {
  ConfigurationError,
  isExplicitMemoryStoreEnabled,
  isValidPostgresUrl,
} from '../config/runtime-config';

export interface SaveEventResult {
  event: BaseEvent;
  duplicate: boolean;
}

export interface EventStoreOptions {
  allowMemory?: boolean;
}

function logStructuredError(operation: string, error: unknown, context?: Record<string, unknown>): void {
  console.error(
    JSON.stringify({
      level: 'error',
      component: 'EventStore',
      operation,
      error: error instanceof Error ? error.message : String(error),
      ...(context ? { context } : {}),
      timestamp: new Date().toISOString(),
    })
  );
}

export class EventStore {
  private prisma?: PrismaClient;
  private memoryEvents: Map<string, BaseEvent> = new Map();
  private memoryIdempotencyIndex: Map<string, string> = new Map();
  private useMemory: boolean;

  constructor(prisma?: PrismaClient, options: EventStoreOptions = {}) {
    this.prisma = prisma;
    const isProd = process.env.NODE_ENV === 'production';
    const wantsMemory =
      Boolean(options.allowMemory) ||
      process.env.DB_MODE === 'memory' ||
      process.env.ALLOW_IN_MEMORY_DEV === 'true' ||
      isExplicitMemoryStoreEnabled();

    if (isProd && wantsMemory) {
      const err = new ConfigurationError(
        'DB_MODE=memory is forbidden when NODE_ENV=production; configure PostgreSQL via DATABASE_URL.'
      );
      logStructuredError('constructor', err);
      throw err;
    }

    this.useMemory = !isProd && wantsMemory;

    if (!this.useMemory) {
      if (!this.prisma) {
        const err = new ConfigurationError(
          'EventStore requires a PrismaClient instance when not running in explicit non-production memory mode.'
        );
        logStructuredError('constructor', err);
        throw err;
      }
      if (isProd && !isValidPostgresUrl(process.env.DATABASE_URL)) {
        const err = new ConfigurationError(
          'EventStore requires a valid PostgreSQL DATABASE_URL in production.'
        );
        logStructuredError('constructor', err);
        throw err;
      }
    }
  }

  private mapPrismaEvent(record: {
    id: string;
    idempotencyKey: string | null;
    type: string;
    source: string;
    payload: unknown;
    metadata: unknown;
    status: string;
    createdAt: Date;
  }): BaseEvent {
    return {
      id: record.id,
      idempotencyKey: record.idempotencyKey ?? undefined,
      type: record.type as BaseEvent['type'],
      source: record.source as BaseEvent['source'],
      payload: record.payload as Record<string, any>,
      metadata: (record.metadata as Record<string, any>) ?? undefined,
      status: record.status as EventStatus,
      createdAt: record.createdAt,
    };
  }

  async saveWithIdempotency(event: BaseEvent): Promise<SaveEventResult> {
    if (!this.useMemory && this.prisma) {
      if (event.idempotencyKey) {
        try {
          const existing = await this.prisma.event.findUnique({
            where: { idempotencyKey: event.idempotencyKey },
          });
          if (existing) {
            return { event: this.mapPrismaEvent(existing), duplicate: true };
          }
        } catch (err) {
          logStructuredError('saveWithIdempotency.findUnique', err, { idempotencyKey: event.idempotencyKey });
          throw err;
        }
      }

      try {
        const saved = await this.prisma.event.create({
          data: {
            idempotencyKey: event.idempotencyKey,
            type: event.type,
            source: event.source,
            payload: event.payload,
            metadata: event.metadata || {},
            status: event.status || EventStatus.PENDING,
          },
        });
        return { event: this.mapPrismaEvent(saved), duplicate: false };
      } catch (err: any) {
        if (err?.code === 'P2002' && event.idempotencyKey) {
          const existing = await this.prisma.event.findUnique({
            where: { idempotencyKey: event.idempotencyKey },
          });
          if (existing) {
            return { event: this.mapPrismaEvent(existing), duplicate: true };
          }
        }
        logStructuredError('save', err, { eventType: event.type, source: event.source });
        throw err;
      }
    }

    if (event.idempotencyKey) {
      const existingId = this.memoryIdempotencyIndex.get(event.idempotencyKey);
      if (existingId) {
        const existing = this.memoryEvents.get(existingId);
        if (existing) {
          return { event: existing, duplicate: true };
        }
      }
    }

    const id = event.id || 'evt_' + Date.now() + '_' + Math.random().toString(36).substring(2, 7);
    const memoryEvent: BaseEvent = {
      ...event,
      id,
      createdAt: new Date(),
      status: event.status || EventStatus.PENDING,
    };
    this.memoryEvents.set(id, memoryEvent);
    if (event.idempotencyKey) {
      this.memoryIdempotencyIndex.set(event.idempotencyKey, id);
    }
    return { event: memoryEvent, duplicate: false };
  }

  async save(event: BaseEvent): Promise<BaseEvent> {
    const result = await this.saveWithIdempotency(event);
    return result.event;
  }

  async updateStatus(eventId: string, status: EventStatus): Promise<void> {
    if (!this.useMemory && this.prisma) {
      try {
        await this.prisma.event.update({
          where: { id: eventId },
          data: { status },
        });
      } catch (err) {
        logStructuredError('updateStatus', err, { eventId, status });
        throw err;
      }
      return;
    }

    const evt = this.memoryEvents.get(eventId);
    if (evt) {
      evt.status = status;
    }
  }

  async getById(eventId: string): Promise<BaseEvent | null> {
    if (!this.useMemory && this.prisma) {
      try {
        const event = await this.prisma.event.findUnique({
          where: { id: eventId },
        });
        if (!event) return null;
        return this.mapPrismaEvent(event);
      } catch (err) {
        logStructuredError('getById', err, { eventId });
        throw err;
      }
    }

    return this.memoryEvents.get(eventId) || null;
  }

  async getByIdempotencyKey(idempotencyKey: string): Promise<BaseEvent | null> {
    if (!this.useMemory && this.prisma) {
      try {
        const event = await this.prisma.event.findUnique({
          where: { idempotencyKey },
        });
        if (!event) return null;
        return this.mapPrismaEvent(event);
      } catch (err) {
        logStructuredError('getByIdempotencyKey', err, { idempotencyKey });
        throw err;
      }
    }

    const existingId = this.memoryIdempotencyIndex.get(idempotencyKey);
    return existingId ? this.memoryEvents.get(existingId) || null : null;
  }

  async getByType(type: string, limit: number = 100): Promise<BaseEvent[]> {
    if (!this.useMemory && this.prisma) {
      try {
        const events = await this.prisma.event.findMany({
          where: { type },
          orderBy: { createdAt: 'desc' },
          take: limit,
        });
        return events.map((e) => this.mapPrismaEvent(e));
      } catch (err) {
        logStructuredError('getByType', err, { type, limit });
        throw err;
      }
    }

    return Array.from(this.memoryEvents.values())
      .filter((e) => e.type === type)
      .slice(0, limit);
  }
}
