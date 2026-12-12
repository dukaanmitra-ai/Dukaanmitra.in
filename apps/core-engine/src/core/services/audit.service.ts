import { PrismaClient } from '@prisma/client';

export interface AuditRecordInput {
  storeId?: string;
  actorId: string;
  actorRole: string;
  action: string;
  entityType: string;
  entityId?: string;
  outcome: 'ALLOWED' | 'DENIED';
  reason?: string;
  details?: Record<string, any>;
}

export interface AuditRecord extends AuditRecordInput {
  id: string;
  createdAt: Date;
}

export class AuditService {
  private prisma?: PrismaClient;
  private memoryLogs: AuditRecord[] = [];

  constructor(prisma?: PrismaClient) {
    this.prisma = prisma;
  }

  private useDb(): boolean {
    return Boolean(this.prisma && process.env.DB_MODE !== 'memory' && process.env.DATABASE_URL);
  }

  async record(entry: AuditRecordInput): Promise<AuditRecord> {
    if (this.useDb()) {
      try {
        const saved = await this.prisma!.auditLog.create({
          data: {
            storeId: entry.storeId || null,
            actorId: entry.actorId,
            actorRole: entry.actorRole,
            action: entry.action,
            entityType: entry.entityType,
            entityId: entry.entityId || null,
            outcome: entry.outcome,
            reason: entry.reason || null,
            details: entry.details || {},
          },
        });
        return {
          id: saved.id,
          storeId: saved.storeId ?? undefined,
          actorId: saved.actorId,
          actorRole: saved.actorRole,
          action: saved.action,
          entityType: saved.entityType,
          entityId: saved.entityId ?? undefined,
          outcome: saved.outcome as 'ALLOWED' | 'DENIED',
          reason: saved.reason ?? undefined,
          details: (saved.details as Record<string, any>) ?? {},
          createdAt: saved.createdAt,
        };
      } catch (_err) {
        // Fallback to memory store when DB is unavailable
      }
    }

    const record: AuditRecord = {
      ...entry,
      id: 'aud_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
      createdAt: new Date(),
    };
    this.memoryLogs.unshift(record);
    return record;
  }

  async list(filters?: { storeId?: string; entityId?: string; outcome?: 'ALLOWED' | 'DENIED'; limit?: number }): Promise<AuditRecord[]> {
    const limit = filters?.limit || 100;
    if (this.useDb()) {
      try {
        const rows = await this.prisma!.auditLog.findMany({
          where: {
            ...(filters?.storeId ? { storeId: filters.storeId } : {}),
            ...(filters?.entityId ? { entityId: filters.entityId } : {}),
            ...(filters?.outcome ? { outcome: filters.outcome } : {}),
          },
          orderBy: { createdAt: 'desc' },
          take: limit,
        });
        return rows.map((r) => ({
          id: r.id,
          storeId: r.storeId ?? undefined,
          actorId: r.actorId,
          actorRole: r.actorRole,
          action: r.action,
          entityType: r.entityType,
          entityId: r.entityId ?? undefined,
          outcome: r.outcome as 'ALLOWED' | 'DENIED',
          reason: r.reason ?? undefined,
          details: (r.details as Record<string, any>) ?? {},
          createdAt: r.createdAt,
        }));
      } catch (_err) {
        // Fallback
      }
    }

    return this.memoryLogs
      .filter((r) => (!filters?.storeId || r.storeId === filters.storeId))
      .filter((r) => (!filters?.entityId || r.entityId === filters.entityId))
      .filter((r) => (!filters?.outcome || r.outcome === filters.outcome))
      .slice(0, limit);
  }
}
