import crypto from 'crypto';
import { PrismaClient } from '@prisma/client';
import {
  BrandCopyCatalogData,
  BrandCopyCatalogDataSchema,
  CatalogAuditEntry,
  PlanDefinition,
  PlansCatalogData,
  PlansCatalogDataSchema,
  VersionedCatalogEnvelope,
} from '../catalog/catalog.schema';
import {
  DEFAULT_BRAND_COPY_CATALOG,
  DEFAULT_PLANS_CATALOG,
} from '../catalog/catalog.defaults';

export interface CatalogActor {
  id: string;
  email?: string;
  role: string;
}

interface CacheEntry<T> {
  envelope: VersionedCatalogEnvelope<T>;
  expiresAt: number;
}

function computeEtag(key: string, version: number, data: unknown): string {
  const hash = crypto
    .createHash('sha256')
    .update(JSON.stringify({ key, version, data }))
    .digest('hex')
    .slice(0, 16);
  return `"${key}-v${version}-${hash}"`;
}

function clone<T>(val: T): T {
  return JSON.parse(JSON.stringify(val));
}

export class CatalogService {
  private readonly prisma?: PrismaClient;
  private readonly cacheTtlMs: number;
  private plansCache: CacheEntry<PlansCatalogData> | null = null;
  private brandCopyCache: CacheEntry<BrandCopyCatalogData> | null = null;

  // In-memory store used both as immediate seed and fallback when Postgres is not configured
  private memoryPlans: VersionedCatalogEnvelope<PlansCatalogData>;
  private memoryBrandCopy: VersionedCatalogEnvelope<BrandCopyCatalogData>;
  private memoryAuditLogs: CatalogAuditEntry[] = [];

  constructor(prisma?: PrismaClient, cacheTtlMs = 60_000) {
    this.prisma = prisma;
    this.cacheTtlMs = cacheTtlMs;

    const now = new Date().toISOString();
    const initialPlans = clone(DEFAULT_PLANS_CATALOG);
    this.memoryPlans = {
      key: 'plans',
      version: 1,
      etag: computeEtag('plans', 1, initialPlans),
      updatedAt: now,
      updatedBy: 'system-seed',
      data: initialPlans,
    };

    const initialBrandCopy = clone(DEFAULT_BRAND_COPY_CATALOG);
    this.memoryBrandCopy = {
      key: 'brand-copy',
      version: 1,
      etag: computeEtag('brand-copy', 1, initialBrandCopy),
      updatedAt: now,
      updatedBy: 'system-seed',
      data: initialBrandCopy,
    };
  }

  private get catalogModel(): any | null {
    const client = this.prisma as any;
    if (client && client.catalogConfig && typeof client.catalogConfig.findUnique === 'function') {
      return client.catalogConfig;
    }
    return null;
  }

  private get auditModel(): any | null {
    const client = this.prisma as any;
    if (client && client.catalogAuditLog && typeof client.catalogAuditLog.create === 'function') {
      return client.catalogAuditLog;
    }
    return null;
  }

  invalidateCache(): { invalidatedAt: string } {
    this.plansCache = null;
    this.brandCopyCache = null;
    return { invalidatedAt: new Date().toISOString() };
  }

  async getPlans(bypassCache = false): Promise<VersionedCatalogEnvelope<PlansCatalogData>> {
    const now = Date.now();
    if (!bypassCache && this.plansCache && this.plansCache.expiresAt > now) {
      return clone(this.plansCache.envelope);
    }

    let envelope = this.memoryPlans;
    const model = this.catalogModel;
    if (model) {
      try {
        const record = await model.findUnique({ where: { key: 'plans' } });
        if (record) {
          const parsed = PlansCatalogDataSchema.parse(record.data);
          envelope = {
            key: 'plans',
            version: record.version,
            etag: record.etag || computeEtag('plans', record.version, parsed),
            updatedAt: new Date(record.updatedAt).toISOString(),
            updatedBy: record.updatedBy || 'system',
            data: parsed,
          };
          this.memoryPlans = envelope;
        } else {
          await model.create({
            data: {
              key: 'plans',
              version: envelope.version,
              etag: envelope.etag,
              data: envelope.data,
              updatedBy: envelope.updatedBy,
            },
          });
        }
      } catch {
        // Fallback to in-memory seeded catalog if Postgres is not reachable
      }
    }

    this.plansCache = { envelope: clone(envelope), expiresAt: now + this.cacheTtlMs };
    return clone(envelope);
  }

  async getPlanById(planId: string): Promise<{ plan: PlanDefinition; version: number; etag: string } | null> {
    const plansEnvelope = await this.getPlans(true);
    const plan = plansEnvelope.data.plans.find((p) => p.id === planId && p.active);
    if (!plan) return null;
    return { plan, version: plansEnvelope.version, etag: plansEnvelope.etag };
  }

  async getBrandCopy(bypassCache = false): Promise<VersionedCatalogEnvelope<BrandCopyCatalogData>> {
    const now = Date.now();
    if (!bypassCache && this.brandCopyCache && this.brandCopyCache.expiresAt > now) {
      return clone(this.brandCopyCache.envelope);
    }

    let envelope = this.memoryBrandCopy;
    const model = this.catalogModel;
    if (model) {
      try {
        const record = await model.findUnique({ where: { key: 'brand-copy' } });
        if (record) {
          const parsed = BrandCopyCatalogDataSchema.parse(record.data);
          envelope = {
            key: 'brand-copy',
            version: record.version,
            etag: record.etag || computeEtag('brand-copy', record.version, parsed),
            updatedAt: new Date(record.updatedAt).toISOString(),
            updatedBy: record.updatedBy || 'system',
            data: parsed,
          };
          this.memoryBrandCopy = envelope;
        } else {
          await model.create({
            data: {
              key: 'brand-copy',
              version: envelope.version,
              etag: envelope.etag,
              data: envelope.data,
              updatedBy: envelope.updatedBy,
            },
          });
        }
      } catch {
        // Fallback to in-memory seeded catalog if Postgres is not reachable
      }
    }

    this.brandCopyCache = { envelope: clone(envelope), expiresAt: now + this.cacheTtlMs };
    return clone(envelope);
  }

  async getFullCatalog(bypassCache = false): Promise<{
    plans: VersionedCatalogEnvelope<PlansCatalogData>;
    brandCopy: VersionedCatalogEnvelope<BrandCopyCatalogData>;
    etag: string;
  }> {
    const [plans, brandCopy] = await Promise.all([
      this.getPlans(bypassCache),
      this.getBrandCopy(bypassCache),
    ]);
    const combinedEtag = computeEtag(
      'catalog',
      plans.version + brandCopy.version,
      { plans: plans.etag, brandCopy: brandCopy.etag }
    );
    return { plans, brandCopy, etag: combinedEtag };
  }

  async updatePlans(
    input: unknown,
    actor: CatalogActor,
    summary = 'Updated pricing plans'
  ): Promise<VersionedCatalogEnvelope<PlansCatalogData>> {
    const validated = PlansCatalogDataSchema.parse(input);
    const current = await this.getPlans(true);
    const nextVersion = current.version + 1;
    const nextEtag = computeEtag('plans', nextVersion, validated);
    const nowIso = new Date().toISOString();

    const nextEnvelope: VersionedCatalogEnvelope<PlansCatalogData> = {
      key: 'plans',
      version: nextVersion,
      etag: nextEtag,
      updatedAt: nowIso,
      updatedBy: actor.email || actor.id,
      data: validated,
    };

    const model = this.catalogModel;
    if (model) {
      try {
        await model.upsert({
          where: { key: 'plans' },
          create: {
            key: 'plans',
            version: nextVersion,
            etag: nextEtag,
            data: validated,
            updatedBy: nextEnvelope.updatedBy,
          },
          update: {
            version: nextVersion,
            etag: nextEtag,
            data: validated,
            updatedBy: nextEnvelope.updatedBy,
          },
        });
      } catch {
        // Persist in memory if Postgres is unavailable
      }
    }

    this.memoryPlans = clone(nextEnvelope);
    this.invalidateCache();

    await this.recordAudit({
      configKey: 'plans',
      previousVersion: current.version,
      newVersion: nextVersion,
      actorId: actor.id,
      actorEmail: actor.email,
      actorRole: actor.role,
      summary,
      diff: {
        planPricesBefore: current.data.plans.map((p) => ({ id: p.id, priceInr: p.priceInr })),
        planPricesAfter: validated.plans.map((p) => ({ id: p.id, priceInr: p.priceInr })),
        trialDaysBefore: current.data.trialPolicy.trialDays,
        trialDaysAfter: validated.trialPolicy.trialDays,
      },
    });

    return clone(nextEnvelope);
  }

  async updateBrandCopy(
    input: unknown,
    actor: CatalogActor,
    summary = 'Updated brand metadata and merchant copy'
  ): Promise<VersionedCatalogEnvelope<BrandCopyCatalogData>> {
    const validated = BrandCopyCatalogDataSchema.parse(input);
    const current = await this.getBrandCopy(true);
    const nextVersion = current.version + 1;
    const nextEtag = computeEtag('brand-copy', nextVersion, validated);
    const nowIso = new Date().toISOString();

    const nextEnvelope: VersionedCatalogEnvelope<BrandCopyCatalogData> = {
      key: 'brand-copy',
      version: nextVersion,
      etag: nextEtag,
      updatedAt: nowIso,
      updatedBy: actor.email || actor.id,
      data: validated,
    };

    const model = this.catalogModel;
    if (model) {
      try {
        await model.upsert({
          where: { key: 'brand-copy' },
          create: {
            key: 'brand-copy',
            version: nextVersion,
            etag: nextEtag,
            data: validated,
            updatedBy: nextEnvelope.updatedBy,
          },
          update: {
            version: nextVersion,
            etag: nextEtag,
            data: validated,
            updatedBy: nextEnvelope.updatedBy,
          },
        });
      } catch {
        // Persist in memory if Postgres is unavailable
      }
    }

    this.memoryBrandCopy = clone(nextEnvelope);
    this.invalidateCache();

    await this.recordAudit({
      configKey: 'brand-copy',
      previousVersion: current.version,
      newVersion: nextVersion,
      actorId: actor.id,
      actorEmail: actor.email,
      actorRole: actor.role,
      summary,
      diff: {
        wordmarkBefore: current.data.brand.wordmark,
        wordmarkAfter: validated.brand.wordmark,
        monogramBefore: current.data.brand.monogram,
        monogramAfter: validated.brand.monogram,
      },
    });

    return clone(nextEnvelope);
  }

  private async recordAudit(entry: Omit<CatalogAuditEntry, 'id' | 'createdAt'>): Promise<void> {
    const auditRecord: CatalogAuditEntry = {
      id: `aud_${crypto.randomBytes(6).toString('hex')}`,
      ...entry,
      createdAt: new Date().toISOString(),
    };

    const model = this.auditModel;
    if (model) {
      try {
        await model.create({
          data: {
            configKey: entry.configKey,
            previousVersion: entry.previousVersion,
            newVersion: entry.newVersion,
            actorId: entry.actorId,
            actorEmail: entry.actorEmail,
            actorRole: entry.actorRole,
            summary: entry.summary,
            diff: entry.diff || {},
          },
        });
      } catch {
        // Fallback to in-memory audit log
      }
    }

    this.memoryAuditLogs.unshift(auditRecord);
    if (this.memoryAuditLogs.length > 100) {
      this.memoryAuditLogs.length = 100;
    }
  }

  async getAuditLogs(limit = 25): Promise<CatalogAuditEntry[]> {
    const safeLimit = Math.max(1, Math.min(limit, 100));
    const model = this.auditModel;
    if (model) {
      try {
        const rows = await model.findMany({
          orderBy: { createdAt: 'desc' },
          take: safeLimit,
        });
        if (Array.isArray(rows) && rows.length > 0) {
          return rows.map((r: any) => ({
            id: r.id,
            configKey: r.configKey,
            previousVersion: r.previousVersion,
            newVersion: r.newVersion,
            actorId: r.actorId,
            actorEmail: r.actorEmail || undefined,
            actorRole: r.actorRole,
            summary: r.summary,
            diff: r.diff || undefined,
            createdAt: new Date(r.createdAt).toISOString(),
          }));
        }
      } catch {
        // Fallback to in-memory audit log
      }
    }
    return clone(this.memoryAuditLogs.slice(0, safeLimit));
  }
}
