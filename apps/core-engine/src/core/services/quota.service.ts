import { PrismaClient } from '@prisma/client';
import { getCanonicalPlan } from './plan.service';

export interface QuotaCheckResult {
  allowed: boolean;
  used: number;
  limit: number | null;
  remaining: number | null;
  planKey: string;
  planName: string;
  monthKey: string;
  upgradeUrl: string;
}

export function getCurrentMonthKey(date: Date = new Date()): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

export function getUpgradeUrl(storeId: string): string {
  const baseUrl = process.env.APP_BASE_URL || 'https://dukaanmitra.in';
  return `${baseUrl}/dashboard?tab=team-billing&storeId=${encodeURIComponent(storeId)}&upgrade=merchant_pro`;
}

export class QuotaService {
  constructor(private prisma: PrismaClient) {}

  private resolveEffectivePlan(
    subscription: {
      status: string;
      currentPeriodEnd: Date | null;
      plan?: {
        key: string;
        name: string;
        monthlyEntryLimit: number | null;
      } | null;
    } | null,
    now: Date
  ): { key: string; name: string; monthlyEntryLimit: number | null } {
    const basic = getCanonicalPlan('khata_basic')!;
    if (!subscription || !subscription.plan) {
      return {
        key: basic.key,
        name: basic.name,
        monthlyEntryLimit: basic.monthlyEntryLimit,
      };
    }

    const isStillActive =
      (subscription.status === 'ACTIVE' || subscription.status === 'TRIALING') &&
      (!subscription.currentPeriodEnd || subscription.currentPeriodEnd > now);

    if (!isStillActive) {
      return {
        key: basic.key,
        name: basic.name,
        monthlyEntryLimit: basic.monthlyEntryLimit,
      };
    }

    return {
      key: subscription.plan.key,
      name: subscription.plan.name,
      monthlyEntryLimit: subscription.plan.monthlyEntryLimit,
    };
  }

  /**
   * Atomically checks the store's monthly entry quota and increments UsageCounter inside a DB transaction.
   * Prevents race conditions under concurrent WhatsApp and web entries.
   */
  async consumeMonthlyEntry(
    storeId: string,
    now: Date = new Date()
  ): Promise<QuotaCheckResult> {
    const monthKey = getCurrentMonthKey(now);
    const upgradeUrl = getUpgradeUrl(storeId);

    return this.prisma.$transaction(async (tx) => {
      const subscription = await tx.subscription.findUnique({
        where: { storeId },
        include: { plan: true },
      });

      const effectivePlan = this.resolveEffectivePlan(subscription, now);
      const limit = effectivePlan.monthlyEntryLimit;

      const existing = await tx.usageCounter.findUnique({
        where: { storeId_monthKey: { storeId, monthKey } },
      });

      const currentCount = existing?.entriesCount ?? 0;

      if (limit !== null && currentCount >= limit) {
        return {
          allowed: false,
          used: currentCount,
          limit,
          remaining: 0,
          planKey: effectivePlan.key,
          planName: effectivePlan.name,
          monthKey,
          upgradeUrl,
        };
      }

      const updated = existing
        ? await tx.usageCounter.update({
            where: { storeId_monthKey: { storeId, monthKey } },
            data: { entriesCount: { increment: 1 } },
          })
        : await tx.usageCounter.create({
            data: { storeId, monthKey, entriesCount: 1 },
          });

      return {
        allowed: true,
        used: updated.entriesCount,
        limit,
        remaining: limit !== null ? Math.max(0, limit - updated.entriesCount) : null,
        planKey: effectivePlan.key,
        planName: effectivePlan.name,
        monthKey,
        upgradeUrl,
      };
    });
  }

  /**
   * Read-only snapshot of a store's current monthly quota usage.
   */
  async getMonthlyUsage(
    storeId: string,
    now: Date = new Date()
  ): Promise<Omit<QuotaCheckResult, 'allowed'>> {
    const monthKey = getCurrentMonthKey(now);
    const [subscription, counter] = await Promise.all([
      this.prisma.subscription.findUnique({
        where: { storeId },
        include: { plan: true },
      }),
      this.prisma.usageCounter.findUnique({
        where: { storeId_monthKey: { storeId, monthKey } },
      }),
    ]);

    const effectivePlan = this.resolveEffectivePlan(subscription, now);
    const used = counter?.entriesCount ?? 0;
    const limit = effectivePlan.monthlyEntryLimit;

    return {
      used,
      limit,
      remaining: limit !== null ? Math.max(0, limit - used) : null,
      planKey: effectivePlan.key,
      planName: effectivePlan.name,
      monthKey,
      upgradeUrl: getUpgradeUrl(storeId),
    };
  }
}
