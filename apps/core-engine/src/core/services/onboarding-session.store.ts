import { PrismaClient } from '@prisma/client';

export interface PendingOnboardingSession {
  phone: string;
  storeName?: string | null;
  status: 'AWAITING_TEMPLATE' | 'COMPLETED' | 'EXPIRED';
  eventId?: string | null;
  metadata?: Record<string, any> | null;
  updatedAt: Date;
}

/**
 * Persists interactive onboarding sessions (e.g. awaiting TEMPLATE_CHOICE)
 * in PostgreSQL via Prisma with an in-memory fallback for offline/unit-test mode.
 */
export class OnboardingSessionStore {
  private static fallbackSessions: Map<string, PendingOnboardingSession> = new Map();

  constructor(private readonly prisma?: PrismaClient) {}

  private canUsePrisma(): boolean {
    return Boolean(
      this.prisma &&
      (this.prisma as any).onboardingSession &&
      process.env.DB_MODE !== 'memory'
    );
  }

  async upsertPending(
    phone: string,
    storeName?: string,
    eventId?: string,
    metadata?: Record<string, any>
  ): Promise<PendingOnboardingSession> {
    const normalizedPhone = phone.trim();
    const record: PendingOnboardingSession = {
      phone: normalizedPhone,
      storeName: storeName ?? null,
      status: 'AWAITING_TEMPLATE',
      eventId: eventId ?? null,
      metadata: metadata ?? { awaiting: 'TEMPLATE_CHOICE' },
      updatedAt: new Date(),
    };

    if (this.canUsePrisma()) {
      try {
        const saved = await this.prisma!.onboardingSession.upsert({
          where: { phone: normalizedPhone },
          create: {
            phone: normalizedPhone,
            storeName: record.storeName,
            status: 'AWAITING_TEMPLATE',
            eventId: record.eventId,
            metadata: record.metadata as any,
          },
          update: {
            storeName: record.storeName ?? undefined,
            status: 'AWAITING_TEMPLATE',
            eventId: record.eventId,
            metadata: record.metadata as any,
          },
        });
        return {
          phone: saved.phone,
          storeName: saved.storeName,
          status: saved.status as PendingOnboardingSession['status'],
          eventId: saved.eventId,
          metadata: saved.metadata as any,
          updatedAt: saved.updatedAt,
        };
      } catch (_err) {
        // Fall back to in-memory store when DB is unavailable
      }
    }

    OnboardingSessionStore.fallbackSessions.set(normalizedPhone, record);
    return record;
  }

  async getPending(phone: string): Promise<PendingOnboardingSession | null> {
    const normalizedPhone = phone.trim();

    if (this.canUsePrisma()) {
      try {
        const found = await this.prisma!.onboardingSession.findUnique({
          where: { phone: normalizedPhone },
        });
        if (found && found.status === 'AWAITING_TEMPLATE') {
          return {
            phone: found.phone,
            storeName: found.storeName,
            status: 'AWAITING_TEMPLATE',
            eventId: found.eventId,
            metadata: found.metadata as any,
            updatedAt: found.updatedAt,
          };
        }
        return null;
      } catch (_err) {
        // Fall back to in-memory store
      }
    }

    const mem = OnboardingSessionStore.fallbackSessions.get(normalizedPhone);
    if (mem && mem.status === 'AWAITING_TEMPLATE') {
      return mem;
    }
    return null;
  }

  async markCompleted(phone: string): Promise<void> {
    const normalizedPhone = phone.trim();

    if (this.canUsePrisma()) {
      try {
        await this.prisma!.onboardingSession.updateMany({
          where: { phone: normalizedPhone },
          data: { status: 'COMPLETED' },
        });
      } catch (_err) {
        // Fall back to in-memory update
      }
    }

    const mem = OnboardingSessionStore.fallbackSessions.get(normalizedPhone);
    if (mem) {
      OnboardingSessionStore.fallbackSessions.set(normalizedPhone, {
        ...mem,
        status: 'COMPLETED',
        updatedAt: new Date(),
      });
    }
  }

  static clearMemory(): void {
    OnboardingSessionStore.fallbackSessions.clear();
  }
}
