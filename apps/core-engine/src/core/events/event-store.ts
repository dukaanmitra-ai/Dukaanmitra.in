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

export class EventStore {
  private prisma?: PrismaClient;
  private memoryEvents: Map<string, BaseEvent> = new Map();
  private memoryIdempotencyIndex: Map<string, string> = new Map();
  private useMemory: boolean;

  constructor(prisma?: PrismaClient, options: EventStoreOptions = {}) {
    this.prisma = prisma;
    const isProd = process.env.NODE_ENV === 'production';
    const explicitMemory = Boolean(options.allowMemory) || isExplicitMemoryStoreEnabled();

    if (isProd && explicitMemory) {
      throw new ConfigurationError(
        'EventStore cannot run in memory mode when NODE_ENV=production. Configure PostgreSQL via DATABASE_URL.'
      );
    }

    this.useMemory = !isProd && explicitMemory;

    if (!this.useMemory) {
      if (!this.prisma) {
        throw new ConfigurationError(
          'EventStore requires a PrismaClient instance when not running in explicit non-production memory mode.'
        );
      }
      if (isProd && !isValidPostgresUrl(process.env.DATABASE_URL)) {
        throw new ConfigurationError(
          'EventStore requires a valid PostgreSQL DATABASE_URL in production.'
        );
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
        const existing = await this.prisma.event.findUnique({
          where: { idempotencyKey: event.idempotencyKey },
        });
        if (existing) {
          return { event: this.mapPrismaEvent(existing), duplicate: true };
        }
      }

      try {
        const saved = await this.prisma.event.create({
          data: {
            idempotencyKey: event.idempotencyKey,
            type: event.type,
            source: event.source,
            payload: event.payload,
            metadata: (event.metadata || {}) as any,
            status: event.status || EventStatus.PENDING,
          },
        });
        return {
          event: { ...this.mapPrismaEvent(saved), guardContext: event.guardContext },
          duplicate: false,
        };
      } catch (err: any) {
        if (err?.code === 'P2002' && event.idempotencyKey) {
          const existing = await this.prisma.event.findUnique({
            where: { idempotencyKey: event.idempotencyKey },
          });
          if (existing) {
            return { event: this.mapPrismaEvent(existing), duplicate: true };
          }
        }
        // Fail fast instead of silently falling back to non-durable memory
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

  async updateStatus(
    eventId: string,
    status: EventStatus,
    metadataPatch?: Record<string, any>
  ): Promise<void> {
    if (!this.useMemory && this.prisma) {
      let mergedMetadata: Record<string, any> | undefined;
      if (metadataPatch) {
        const existing = await this.prisma.event.findUnique({
          where: { id: eventId },
          select: { metadata: true },
        });
        const existingMeta =
          existing?.metadata && typeof existing.metadata === 'object' && !Array.isArray(existing.metadata)
            ? (existing.metadata as Record<string, any>)
            : {};
        mergedMetadata = { ...existingMeta, ...metadataPatch };
      }

      await this.prisma.event.update({
        where: { id: eventId },
        data: mergedMetadata ? { status, metadata: mergedMetadata } : { status },
      });
      return;
    }

    const evt = this.memoryEvents.get(eventId);
    if (evt) {
      evt.status = status;
      if (metadataPatch) {
        evt.metadata = { ...(evt.metadata || {}), ...metadataPatch };
      }
    }
  }

  async markFailed(
    eventId: string,
    details: { error: string; attempts: number; queue: string; failedAt?: string }
  ): Promise<void> {
    await this.updateStatus(eventId, EventStatus.FAILED, {
      lastError: details.error,
      attempts: details.attempts,
      failedQueue: details.queue,
      failedAt: details.failedAt || new Date().toISOString(),
    });
  }

  async getById(eventId: string): Promise<BaseEvent | null> {
    if (!this.useMemory && this.prisma) {
      const event = await this.prisma.event.findUnique({
        where: { id: eventId },
      });
      if (!event) return null;
      return this.mapPrismaEvent(event);
    }

    return this.memoryEvents.get(eventId) || null;
  }

  async getByIdempotencyKey(idempotencyKey: string): Promise<BaseEvent | null> {
    if (!this.useMemory && this.prisma) {
      const event = await this.prisma.event.findUnique({
        where: { idempotencyKey },
      });
      if (!event) return null;
      return this.mapPrismaEvent(event);
    }

    const existingId = this.memoryIdempotencyIndex.get(idempotencyKey);
    return existingId ? this.memoryEvents.get(existingId) || null : null;
  }

  async getByType(type: string, limit: number = 100): Promise<BaseEvent[]> {
    if (!this.useMemory && this.prisma) {
      const events = await this.prisma.event.findMany({
        where: { type },
        orderBy: { createdAt: 'desc' },
        take: limit,
      });
      return events.map((e) => this.mapPrismaEvent(e));
    }

    return Array.from(this.memoryEvents.values())
      .filter((e) => e.type === type)
      .slice(0, limit);
  }
}
