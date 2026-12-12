import { PrismaClient } from '@prisma/client';
import { BaseEvent, EventStatus } from './types';

export class EventStore {
  private prisma?: PrismaClient;
  private memoryEvents: Map<string, BaseEvent> = new Map();
  private memoryByIdempotencyKey: Map<string, BaseEvent> = new Map();

  constructor(prisma?: PrismaClient) {
    this.prisma = prisma;
  }

  async findByIdempotencyKey(idempotencyKey: string): Promise<BaseEvent | null> {
    if (!idempotencyKey) return null;
    if (this.prisma && process.env.DB_MODE !== 'memory' && process.env.DATABASE_URL) {
      try {
        const existing = await this.prisma.event.findUnique({
          where: { idempotencyKey },
        });
        if (existing) {
          return {
            id: existing.id,
            type: existing.type as any,
            source: existing.source as any,
            payload: existing.payload as any,
            metadata: existing.metadata as any,
            status: existing.status as any,
            idempotencyKey: existing.idempotencyKey ?? undefined,
            actorId: existing.actorId ?? undefined,
            actorRole: existing.actorRole ?? undefined,
            createdAt: existing.createdAt,
          };
        }
      } catch (_err) {
        // Fall back gracefully to memory store
      }
    }
    return this.memoryByIdempotencyKey.get(idempotencyKey) || null;
  }

  async save(event: BaseEvent): Promise<BaseEvent & { deduplicated?: boolean }> {
    if (event.idempotencyKey) {
      const existing = await this.findByIdempotencyKey(event.idempotencyKey);
      if (existing) {
        return { ...existing, deduplicated: true };
      }
    }

    if (this.prisma && process.env.DB_MODE !== 'memory' && process.env.DATABASE_URL) {
      try {
        const saved = await this.prisma.event.create({
          data: {
            type: event.type,
            source: event.source,
            payload: event.payload,
            metadata: event.metadata || {},
            status: event.status || EventStatus.PENDING,
            idempotencyKey: event.idempotencyKey || null,
            actorId: event.actorId || null,
            actorRole: event.actorRole || null,
          },
        });

        return {
          id: saved.id,
          type: saved.type as any,
          source: saved.source as any,
          payload: saved.payload as any,
          metadata: saved.metadata as any,
          status: saved.status as any,
          idempotencyKey: saved.idempotencyKey ?? undefined,
          actorId: saved.actorId ?? undefined,
          actorRole: saved.actorRole ?? undefined,
          createdAt: saved.createdAt,
          deduplicated: false,
        };
      } catch (_err) {
        // Fall back gracefully to memory store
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
      this.memoryByIdempotencyKey.set(event.idempotencyKey, memoryEvent);
    }
    return { ...memoryEvent, deduplicated: false };
  }

  async listRecent(limit: number = 100): Promise<BaseEvent[]> {
    if (this.prisma && process.env.DB_MODE !== 'memory' && process.env.DATABASE_URL) {
      try {
        const events = await this.prisma.event.findMany({
          orderBy: { createdAt: 'desc' },
          take: limit,
        });
        return events.map(event => ({
          id: event.id,
          type: event.type as any,
          source: event.source as any,
          payload: event.payload as any,
          metadata: event.metadata as any,
          status: event.status as any,
          idempotencyKey: event.idempotencyKey ?? undefined,
          actorId: event.actorId ?? undefined,
          actorRole: event.actorRole ?? undefined,
          createdAt: event.createdAt,
        }));
      } catch (_err) {
        // Fall back
      }
    }

    return Array.from(this.memoryEvents.values())
      .sort((a, b) => (b.createdAt?.getTime() || 0) - (a.createdAt?.getTime() || 0))
      .slice(0, limit);
  }

  async updateStatus(eventId: string, status: EventStatus): Promise<void> {
    if (this.prisma && process.env.DB_MODE !== 'memory' && process.env.DATABASE_URL) {
      try {
        await this.prisma.event.update({
          where: { id: eventId },
          data: { status },
        });
        return;
      } catch (_err) {
        // Fall back
      }
    }

    const evt = this.memoryEvents.get(eventId);
    if (evt) {
      evt.status = status;
    }
  }

  async getById(eventId: string): Promise<BaseEvent | null> {
    if (this.prisma && process.env.DB_MODE !== 'memory' && process.env.DATABASE_URL) {
      try {
        const event = await this.prisma.event.findUnique({
          where: { id: eventId },
        });

        if (!event) return null;

        return {
          id: event.id,
          type: event.type as any,
          source: event.source as any,
          payload: event.payload as any,
          metadata: event.metadata as any,
          status: event.status as any,
          createdAt: event.createdAt,
        };
      } catch (_err) {
        // Fall back
      }
    }

    return this.memoryEvents.get(eventId) || null;
  }

  async getByType(type: string, limit: number = 100): Promise<BaseEvent[]> {
    if (this.prisma && process.env.DB_MODE !== 'memory' && process.env.DATABASE_URL) {
      try {
        const events = await this.prisma.event.findMany({
          where: { type },
          orderBy: { createdAt: 'desc' },
          take: limit,
        });

        return events.map(event => ({
          id: event.id,
          type: event.type as any,
          source: event.source as any,
          payload: event.payload as any,
          metadata: event.metadata as any,
          status: event.status as any,
          createdAt: event.createdAt,
        }));
      } catch (_err) {
        // Fall back
      }
    }

    return Array.from(this.memoryEvents.values())
      .filter(e => e.type === type)
      .slice(0, limit);
  }
}