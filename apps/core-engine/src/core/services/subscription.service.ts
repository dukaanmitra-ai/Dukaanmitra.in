import crypto from 'crypto';
import axios from 'axios';
import { PrismaClient, SubscriptionStatus } from '@prisma/client';
import { CANONICAL_PLANS, getCanonicalPlan, seedCanonicalPlans } from './plan.service';
import { QuotaService } from './quota.service';

export interface VerifySubscriptionInput {
  razorpay_subscription_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
  planKey?: string;
}

export class SubscriptionService {
  private quotaService: QuotaService;

  constructor(private prisma: PrismaClient) {
    this.quotaService = new QuotaService(prisma);
  }

  private getRazorpayCredentials() {
    return {
      keyId: process.env.RAZORPAY_KEY_ID || '',
      keySecret: process.env.RAZORPAY_KEY_SECRET || '',
      webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET || process.env.RAZORPAY_KEY_SECRET || '',
    };
  }

  private timingSafeHexEqual(a: string, b: string): boolean {
    const bufA = Buffer.from(a, 'utf8');
    const bufB = Buffer.from(b, 'utf8');
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  }

  async getSubscriptionSummary(storeId: string) {
    const [subscription, usage, activeStaffCount] = await Promise.all([
      this.prisma.subscription.findUnique({
        where: { storeId },
        include: { plan: true },
      }),
      this.quotaService.getMonthlyUsage(storeId),
      this.prisma.staffMember.count({
        where: { storeId, status: { in: ['ACTIVE', 'INVITED'] } },
      }),
    ]);

    const basic = getCanonicalPlan('khata_basic')!;
    const activePlan = subscription?.plan
      ? {
          key: subscription.plan.key,
          name: subscription.plan.name,
          priceInr: subscription.plan.priceInr,
          monthlyEntryLimit: subscription.plan.monthlyEntryLimit,
          maxStaffSeats: subscription.plan.maxStaffSeats,
          features: subscription.plan.features,
        }
      : {
          key: basic.key,
          name: basic.name,
          priceInr: basic.priceInr,
          monthlyEntryLimit: basic.monthlyEntryLimit,
          maxStaffSeats: basic.maxStaffSeats,
          features: basic.features,
        };

    return {
      storeId,
      plan: activePlan,
      subscription: subscription
        ? {
            id: subscription.id,
            status: subscription.status,
            razorpaySubscriptionId: subscription.razorpaySubscriptionId,
            currentPeriodStart: subscription.currentPeriodStart,
            currentPeriodEnd: subscription.currentPeriodEnd,
            cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
            cancelledAt: subscription.cancelledAt,
          }
        : {
            id: null,
            status: 'ACTIVE' as SubscriptionStatus,
            razorpaySubscriptionId: null,
            currentPeriodStart: null,
            currentPeriodEnd: null,
            cancelAtPeriodEnd: false,
            cancelledAt: null,
          },
      usage,
      seats: {
        used: activeStaffCount,
        max: activePlan.maxStaffSeats,
      },
      plans: CANONICAL_PLANS,
    };
  }

  async createSubscriptionCheckout(storeId: string, planKey: string) {
    const planDef = getCanonicalPlan(planKey);
    if (!planDef || planDef.priceInr <= 0) {
      throw new Error(`Invalid paid plan key: ${planKey}`);
    }

    let dbPlan = await this.prisma.plan.findUnique({ where: { key: planKey } });
    if (!dbPlan) {
      await seedCanonicalPlans(this.prisma);
      dbPlan = await this.prisma.plan.findUnique({ where: { key: planKey } });
    }
    if (!dbPlan) {
      throw new Error(`Plan ${planKey} could not be resolved`);
    }

    const { keyId, keySecret } = this.getRazorpayCredentials();
    let razorpaySubscriptionId: string;
    let shortUrl: string | undefined;

    if (keyId && keySecret && !keyId.startsWith('rzp_test_dummy')) {
      const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
      const rzpRes = await axios.post(
        'https://api.razorpay.com/v1/subscriptions',
        {
          plan_id: dbPlan.razorpayPlanId || `plan_${planKey}`,
          total_count: 120,
          customer_notify: 1,
          notes: {
            storeId,
            planKey,
          },
        },
        {
          headers: {
            Authorization: `Basic ${auth}`,
            'Content-Type': 'application/json',
          },
        }
      );
      razorpaySubscriptionId = rzpRes.data.id;
      shortUrl = rzpRes.data.short_url;
    } else {
      // Sandbox/local fallback when live Razorpay credentials are not configured
      razorpaySubscriptionId = `sub_${crypto.randomBytes(8).toString('hex')}`;
    }

    const subscription = await this.prisma.subscription.upsert({
      where: { storeId },
      update: {
        planId: dbPlan.id,
        razorpaySubscriptionId,
        status: 'TRIALING',
        cancelAtPeriodEnd: false,
        cancelledAt: null,
      },
      create: {
        storeId,
        planId: dbPlan.id,
        razorpaySubscriptionId,
        status: 'TRIALING',
      },
    });

    return {
      subscription_id: razorpaySubscriptionId,
      razorpay_subscription_id: razorpaySubscriptionId,
      internalSubscriptionId: subscription.id,
      key_id: keyId || 'rzp_test_dummy',
      planKey: dbPlan.key,
      planName: dbPlan.name,
      priceInr: dbPlan.priceInr,
      currency: 'INR',
      short_url: shortUrl,
    };
  }

  /**
   * Verifies Razorpay subscription checkout signature (HMAC-SHA256 of payment_id|subscription_id)
   * and activates the subscription immediately, lifting the 100-entry Khata Basic cap.
   */
  async verifySubscriptionPayment(storeId: string, input: VerifySubscriptionInput) {
    const { razorpay_subscription_id, razorpay_payment_id, razorpay_signature, planKey } = input;
    if (!razorpay_subscription_id || !razorpay_payment_id || !razorpay_signature) {
      throw new Error('Missing required Razorpay subscription verification fields');
    }

    const { keySecret } = this.getRazorpayCredentials();
    const expectedSignature = crypto
      .createHmac('sha256', keySecret)
      .update(`${razorpay_payment_id}|${razorpay_subscription_id}`)
      .digest('hex');

    if (!this.timingSafeHexEqual(expectedSignature, razorpay_signature)) {
      const err: any = new Error('Invalid Razorpay subscription signature');
      err.statusCode = 400;
      throw err;
    }

    const now = new Date();
    const periodEnd = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

    let planId: string | undefined;
    if (planKey) {
      const dbPlan = await this.prisma.plan.findUnique({ where: { key: planKey } });
      if (dbPlan) planId = dbPlan.id;
    }

    const existing = await this.prisma.subscription.findUnique({ where: { storeId } });
    if (!existing && !planId) {
      throw new Error('Subscription not found for store');
    }

    const updated = existing
      ? await this.prisma.subscription.update({
          where: { storeId },
          data: {
            ...(planId ? { planId } : {}),
            razorpaySubscriptionId: razorpay_subscription_id,
            status: 'ACTIVE',
            currentPeriodStart: now,
            currentPeriodEnd: periodEnd,
            cancelAtPeriodEnd: false,
            cancelledAt: null,
          },
          include: { plan: true },
        })
      : await this.prisma.subscription.create({
          data: {
            storeId,
            planId: planId!,
            razorpaySubscriptionId: razorpay_subscription_id,
            status: 'ACTIVE',
            currentPeriodStart: now,
            currentPeriodEnd: periodEnd,
            cancelAtPeriodEnd: false,
          },
          include: { plan: true },
        });

    return updated;
  }

  /**
   * Schedules period-end cancellation in Razorpay while preserving paid access until currentPeriodEnd.
   */
  async cancelSubscriptionAtPeriodEnd(storeId: string) {
    const subscription = await this.prisma.subscription.findUnique({
      where: { storeId },
      include: { plan: true },
    });

    if (!subscription) {
      const err: any = new Error('No active subscription found for store');
      err.statusCode = 404;
      throw err;
    }

    const { keyId, keySecret } = this.getRazorpayCredentials();
    if (
      subscription.razorpaySubscriptionId &&
      keyId &&
      keySecret &&
      !keyId.startsWith('rzp_test_dummy')
    ) {
      const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
      await axios.post(
        `https://api.razorpay.com/v1/subscriptions/${subscription.razorpaySubscriptionId}/cancel`,
        { cancel_at_cycle_end: 1 },
        {
          headers: {
            Authorization: `Basic ${auth}`,
            'Content-Type': 'application/json',
          },
        }
      );
    }

    const now = new Date();
    const effectiveEnd =
      subscription.currentPeriodEnd || new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

    return this.prisma.subscription.update({
      where: { storeId },
      data: {
        cancelAtPeriodEnd: true,
        cancelledAt: now,
        currentPeriodEnd: effectiveEnd,
        // Status remains ACTIVE until currentPeriodEnd
        status: 'ACTIVE',
      },
      include: { plan: true },
    });
  }

  /**
   * Verifies Razorpay webhook HMAC-SHA256 signature BEFORE mutating any Subscription state.
   */
  async reconcileWebhook(rawBody: string, signature: string | undefined) {
    if (!signature) {
      const err: any = new Error('Missing x-razorpay-signature header');
      err.statusCode = 401;
      throw err;
    }

    const { webhookSecret } = this.getRazorpayCredentials();
    if (!webhookSecret) {
      const err: any = new Error('RAZORPAY_WEBHOOK_SECRET is not configured');
      err.statusCode = 500;
      throw err;
    }

    const expectedSignature = crypto
      .createHmac('sha256', webhookSecret)
      .update(rawBody)
      .digest('hex');

    if (!this.timingSafeHexEqual(expectedSignature, signature)) {
      const err: any = new Error('Invalid Razorpay webhook signature');
      err.statusCode = 401;
      throw err;
    }

    const payload = JSON.parse(rawBody);
    const eventName: string = payload.event || '';
    const subEntity = payload?.payload?.subscription?.entity;
    const razorpaySubscriptionId: string | undefined = subEntity?.id;

    if (!razorpaySubscriptionId) {
      return { handled: false, event: eventName };
    }

    const existing = await this.prisma.subscription.findUnique({
      where: { razorpaySubscriptionId },
    });

    if (!existing) {
      return { handled: false, event: eventName, razorpaySubscriptionId };
    }

    const periodStart = subEntity.current_start
      ? new Date(subEntity.current_start * 1000)
      : existing.currentPeriodStart;
    const periodEnd = subEntity.current_end
      ? new Date(subEntity.current_end * 1000)
      : existing.currentPeriodEnd;

    let nextStatus: SubscriptionStatus = existing.status;
    let cancelAtPeriodEnd = existing.cancelAtPeriodEnd;
    let cancelledAt = existing.cancelledAt;

    switch (eventName) {
      case 'subscription.activated':
      case 'subscription.charged':
        nextStatus = 'ACTIVE';
        cancelAtPeriodEnd = false;
        break;
      case 'subscription.pending':
      case 'subscription.halted':
        nextStatus = 'PAST_DUE';
        break;
      case 'subscription.cancelled':
        nextStatus = 'CANCELLED';
        cancelAtPeriodEnd = true;
        cancelledAt = new Date();
        break;
      case 'subscription.completed':
        nextStatus = 'EXPIRED';
        break;
      default:
        return { handled: false, event: eventName, razorpaySubscriptionId };
    }

    const updated = await this.prisma.subscription.update({
      where: { id: existing.id },
      data: {
        status: nextStatus,
        currentPeriodStart: periodStart,
        currentPeriodEnd: periodEnd,
        cancelAtPeriodEnd,
        cancelledAt,
      },
    });

    return {
      handled: true,
      event: eventName,
      subscription: updated,
    };
  }

  /**
   * Exports store sales/ledger rows as an Excel-compatible UTF-8 BOM CSV string.
   */
  async exportStoreLedgerCsv(storeId: string): Promise<string> {
    const sales = await this.prisma.sale.findMany({
      where: { storeId },
      include: {
        customer: true,
        items: { include: { product: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    const escapeCsv = (val: unknown): string => {
      const str = String(val ?? '');
      if (/[",\n\r]/.test(str)) {
        return `"${str.replace(/"/g, '""')}"`;
      }
      return str;
    };

    const header = ['Date', 'Sale ID', 'Customer', 'Phone', 'Mode', 'Source', 'Amount (INR)', 'Items'];
    const rows = sales.map((sale) => {
      const itemSummary = sale.items
        .map((it) => `${it.product?.name || it.productId} x${it.quantity}`)
        .join('; ');
      return [
        sale.createdAt.toISOString(),
        sale.id,
        sale.customer?.name || 'Walk-in',
        sale.customer?.phone || '',
        sale.mode,
        sale.source,
        sale.amount.toFixed(2),
        itemSummary,
      ]
        .map(escapeCsv)
        .join(',');
    });

    // UTF-8 BOM so Microsoft Excel opens INR currency and Hindi/Unicode text cleanly
    return '\uFEFF' + [header.join(','), ...rows].join('\r\n');
  }
}
