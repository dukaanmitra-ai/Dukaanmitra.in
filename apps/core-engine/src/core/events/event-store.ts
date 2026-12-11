import { PrismaClient } from '@prisma/client';
import { BaseEvent, EventStatus } from './types';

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

  constructor(prisma?: PrismaClient) {
    this.prisma = prisma;
    if (process.env.NODE_ENV === 'production' && process.env.DB_MODE === 'memory') {
      const err = new Error('DB_MODE=memory is forbidden when NODE_ENV=production; configure PostgreSQL DATABASE_URL');
      logStructuredError('constructor', err);
      throw err;
    }
  }

  private isMemoryMode(): boolean {
    if (process.env.NODE_ENV === 'production') {
      return false;
    }
    return process.env.DB_MODE === 'memory';
  }

  private requirePrisma(operation: string): PrismaClient {
    if (!this.prisma) {
      const err = new Error('EventStore requires a PrismaClient instance when DB_MODE is not set to memory');
      logStructuredError(operation, err);
      throw err;
    }
    if (process.env.NODE_ENV === 'production' && !process.env.DATABASE_URL) {
      const err = new Error('DATABASE_URL must be configured when NODE_ENV=production');
      logStructuredError(operation, err);
      throw err;
    }
    return this.prisma;
  }

  async save(event: BaseEvent): Promise<BaseEvent> {
    if (this.isMemoryMode()) {
      const id = event.id || 'evt_' + Date.now() + '_' + Math.random().toString(36).substring(2, 7);
      const memoryEvent: BaseEvent = {
        ...event,
        id,
        createdAt: new Date(),
        status: event.status || EventStatus.PENDING,
      };
      this.memoryEvents.set(id, memoryEvent);
      return memoryEvent;
    }

    const prisma = this.requirePrisma('save');
    try {
      const saved = await prisma.event.create({
        data: {
          type: event.type,
          source: event.source,
          payload: event.payload,
          metadata: event.metadata || {},
          status: event.status || EventStatus.PENDING,
        },
      });

      return {
        id: saved.id,
        type: saved.type as any,
        source: saved.source as any,
        payload: saved.payload as any,
        metadata: saved.metadata as any,
        status: saved.status as any,
        createdAt: saved.createdAt,
      };
    } catch (err) {
      logStructuredError('save', err, { eventType: event.type, source: event.source });
      throw err;
    }
  }

  async updateStatus(eventId: string, status: EventStatus): Promise<void> {
    if (this.isMemoryMode()) {
      const evt = this.memoryEvents.get(eventId);
      if (evt) {
        evt.status = status;
      }
      return;
    }

    const prisma = this.requirePrisma('updateStatus');
    try {
      await prisma.event.update({
        where: { id: eventId },
        data: { status },
      });
    } catch (err) {
      logStructuredError('updateStatus', err, { eventId, status });
      throw err;
    }
  }

  async getById(eventId: string): Promise<BaseEvent | null> {
    if (this.isMemoryMode()) {
      return this.memoryEvents.get(eventId) || null;
    }

    const prisma = this.requirePrisma('getById');
    try {
      const event = await prisma.event.findUnique({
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
    } catch (err) {
      logStructuredError('getById', err, { eventId });
      throw err;
    }
  }

  async getByType(type: string, limit: number = 100): Promise<BaseEvent[]> {
    if (this.isMemoryMode()) {
      return Array.from(this.memoryEvents.values())
        .filter(e => e.type === type)
        .slice(0, limit);
    }

    const prisma = this.requirePrisma('getByType');
    try {
      const events = await prisma.event.findMany({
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
    } catch (err) {
      logStructuredError('getByType', err, { type, limit });
      throw err;
    }
  }
}