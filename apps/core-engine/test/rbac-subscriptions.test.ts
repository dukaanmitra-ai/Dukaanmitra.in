import assert from 'assert';
import crypto from 'crypto';
import express from 'express';
import http from 'http';
import { createAppRoutes } from '../src/api/routes/app.routes';
import { BillParserAgent } from '../src/core/agents/bill-parser.agent';
import { CANONICAL_PLANS } from '../src/core/services/plan.service';
import { signStaffToken } from '../src/api/middleware/rbac.middleware';
import { EventSource, EventType } from '../src/core/events/types';

/**
 * In-memory Prisma mock supporting transactions, Plan, Subscription, StaffMember, UsageCounter, Product, Store, and Sale.
 */
function createMockPrisma() {
  const plans = new Map<string, any>();
  const subscriptions = new Map<string, any>(); // keyed by storeId
  const staffMembers = new Map<string, any>(); // keyed by id
  const usageCounters = new Map<string, any>(); // keyed by `${storeId}:${monthKey}`
  const stores = new Map<string, any>();
  const products = new Map<string, any>();
  const sales: any[] = [];

  for (const p of CANONICAL_PLANS) {
    const id = `plan_id_${p.key}`;
    plans.set(p.key, {
      id,
      key: p.key,
      name: p.name,
      priceInr: p.priceInr,
      monthlyEntryLimit: p.monthlyEntryLimit,
      maxStaffSeats: p.maxStaffSeats,
      razorpayPlanId: p.priceInr > 0 ? `plan_${p.key}` : null,
      features: p.features,
      isActive: true,
    });
  }

  stores.set('store_1', {
    id: 'store_1',
    name: 'Sharma Kirana & General Store',
    phone: '+919876543210',
  });

  products.set('prod_1', {
    id: 'prod_1',
    storeId: 'store_1',
    sku: 'ATT-5KG',
    name: 'Aashirvaad Atta 5kg',
    costPrice: 210,
    sellPrice: 265,
    currentStock: 12,
    lowStockAlert: 5,
    isService: false,
    isActive: true,
  });

  sales.push({
    id: 'sale_1',
    storeId: 'store_1',
    amount: 530,
    mode: 'UPI',
    source: 'APP',
    createdAt: new Date('2026-12-01T10:00:00Z'),
    customer: { name: 'Ramesh Singh', phone: '+919876500001' },
    items: [{ productId: 'prod_1', quantity: 2, product: { name: 'Aashirvaad Atta 5kg' } }],
  });

  const getPlanById = (planId: string) =>
    Array.from(plans.values()).find((p) => p.id === planId) || null;

  const prisma: any = {
    $transaction: async (fn: (tx: any) => Promise<any>) => fn(prisma),
    store: {
      findUnique: async ({ where }: any) => {
        if (where.id) return stores.get(where.id) || null;
        if (where.phone) {
          return Array.from(stores.values()).find((s) => s.phone === where.phone) || null;
        }
        return null;
      },
    },
    plan: {
      findUnique: async ({ where }: any) => plans.get(where.key) || null,
      upsert: async ({ where, create, update }: any) => {
        const existing = plans.get(where.key);
        const rec = existing
          ? { ...existing, ...update }
          : { id: `plan_id_${where.key}`, ...create };
        plans.set(where.key, rec);
        return rec;
      },
    },
    subscription: {
      findUnique: async ({ where, include }: any) => {
        let sub = null;
        if (where.storeId) {
          sub = subscriptions.get(where.storeId) || null;
        } else if (where.razorpaySubscriptionId) {
          sub =
            Array.from(subscriptions.values()).find(
              (s) => s.razorpaySubscriptionId === where.razorpaySubscriptionId
            ) || null;
        }
        if (!sub) return null;
        return include?.plan ? { ...sub, plan: getPlanById(sub.planId) } : { ...sub };
      },
      upsert: async ({ where, create, update, include }: any) => {
        const existing = subscriptions.get(where.storeId);
        const rec = existing
          ? { ...existing, ...update }
          : { id: `sub_db_${Date.now()}`, ...create };
        subscriptions.set(where.storeId, rec);
        return include?.plan ? { ...rec, plan: getPlanById(rec.planId) } : { ...rec };
      },
      update: async ({ where, data, include }: any) => {
        const existing = where.storeId
          ? subscriptions.get(where.storeId)
          : Array.from(subscriptions.values()).find((s) => s.id === where.id);
        if (!existing) throw new Error('Subscription not found');
        const updated = { ...existing, ...data };
        subscriptions.set(updated.storeId, updated);
        return include?.plan ? { ...updated, plan: getPlanById(updated.planId) } : { ...updated };
      },
      create: async ({ data, include }: any) => {
        const rec = { id: `sub_db_${Date.now()}`, ...data };
        subscriptions.set(rec.storeId, rec);
        return include?.plan ? { ...rec, plan: getPlanById(rec.planId) } : { ...rec };
      },
    },
    staffMember: {
      findMany: async ({ where }: any) => {
        return Array.from(staffMembers.values()).filter((m) => {
          if (where.storeId && m.storeId !== where.storeId) return false;
          if (where.status?.not && m.status === where.status.not) return false;
          return true;
        });
      },
      count: async ({ where }: any) => {
        return Array.from(staffMembers.values()).filter((m) => {
          if (where.storeId && m.storeId !== where.storeId) return false;
          if (where.status?.in && !where.status.in.includes(m.status)) return false;
          return true;
        }).length;
      },
      findUnique: async ({ where }: any) => {
        if (where.id) return staffMembers.get(where.id) || null;
        if (where.inviteToken) {
          return (
            Array.from(staffMembers.values()).find((m) => m.inviteToken === where.inviteToken) ||
            null
          );
        }
        if (where.storeId_phone) {
          return (
            Array.from(staffMembers.values()).find(
              (m) =>
                m.storeId === where.storeId_phone.storeId &&
                m.phone === where.storeId_phone.phone
            ) || null
          );
        }
        return null;
      },
      findFirst: async ({ where }: any) => {
        return (
          Array.from(staffMembers.values()).find((m) => {
            if (where.id && m.id !== where.id) return false;
            if (where.storeId && m.storeId !== where.storeId) return false;
            if (where.phone && m.phone !== where.phone) return false;
            if (where.status && m.status !== where.status) return false;
            return true;
          }) || null
        );
      },
      upsert: async ({ where, create, update }: any) => {
        const existing = Array.from(staffMembers.values()).find(
          (m) =>
            m.storeId === where.storeId_phone.storeId && m.phone === where.storeId_phone.phone
        );
        const rec = existing
          ? { ...existing, ...update }
          : { id: `staff_${staffMembers.size + 1}`, ...create };
        staffMembers.set(rec.id, rec);
        return rec;
      },
      update: async ({ where, data }: any) => {
        const existing = staffMembers.get(where.id);
        if (!existing) throw new Error('Staff not found');
        const updated = { ...existing, ...data };
        staffMembers.set(where.id, updated);
        return updated;
      },
    },
    usageCounter: {
      findUnique: async ({ where }: any) => {
        const key = `${where.storeId_monthKey.storeId}:${where.storeId_monthKey.monthKey}`;
        return usageCounters.get(key) || null;
      },
      create: async ({ data }: any) => {
        const key = `${data.storeId}:${data.monthKey}`;
        const rec = { id: `uc_${key}`, ...data };
        usageCounters.set(key, rec);
        return rec;
      },
      update: async ({ where, data }: any) => {
        const key = `${where.storeId_monthKey.storeId}:${where.storeId_monthKey.monthKey}`;
        const existing = usageCounters.get(key);
        const nextCount =
          typeof data.entriesCount === 'object' && data.entriesCount.increment
            ? existing.entriesCount + data.entriesCount.increment
            : data.entriesCount;
        const updated = { ...existing, entriesCount: nextCount };
        usageCounters.set(key, updated);
        return updated;
      },
    },
    product: {
      findMany: async ({ where }: any) =>
        Array.from(products.values()).filter(
          (p) => p.storeId === where.storeId && p.isActive === true
        ),
    },
    sale: {
      findMany: async ({ where }: any) => sales.filter((s) => s.storeId === where.storeId),
    },
  };

  return { prisma, usageCounters, subscriptions, staffMembers };
}

async function request(
  baseUrl: string,
  method: string,
  path: string,
  body?: any,
  headers: Record<string, string> = {}
): Promise<{ status: number; body: any; raw: string; headers: http.IncomingHttpHeaders }> {
  const payload = body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined;
  return new Promise((resolve, reject) => {
    const url = new URL(path, baseUrl);
    const req = http.request(
      url,
      {
        method,
        headers: {
          ...(payload ? { 'Content-Type': 'application/json' } : {}),
          ...headers,
        },
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => (raw += chunk));
        res.on('end', () => {
          let parsed: any = raw;
          try {
            parsed = JSON.parse(raw);
          } catch {
            // keep raw string for CSV responses
          }
          resolve({ status: res.statusCode || 0, body: parsed, raw, headers: res.headers });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function runTests() {
  console.log('🧪 Starting RBAC, Monthly Quota & Razorpay Subscriptions Test Suite...\n');

  process.env.RAZORPAY_KEY_SECRET = 'test_rzp_secret_123';
  process.env.RAZORPAY_WEBHOOK_SECRET = 'test_webhook_secret_456';

  const { prisma, usageCounters } = createMockPrisma();
  const routedEvents: any[] = [];
  const mockEventRouter: any = {
    route: async (event: any) => {
      routedEvents.push(event);
    },
  };

  const app = express();
  app.use(
    express.json({
      verify: (req: any, _res, buf) => {
        req.rawBody = buf.toString('utf8');
      },
    })
  );
  app.use('/api', createAppRoutes(mockEventRouter, prisma));

  const server = app.listen(0);
  const address = server.address() as any;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    // 1. Canonical Plans
    const plansRes = await request(baseUrl, 'GET', '/api/plans');
    assert.strictEqual(plansRes.status, 200);
    assert.strictEqual(plansRes.body.plans.length, 3);
    const basic = plansRes.body.plans.find((p: any) => p.key === 'khata_basic');
    const pro = plansRes.body.plans.find((p: any) => p.key === 'merchant_pro');
    const growth = plansRes.body.plans.find((p: any) => p.key === 'growth_supply');
    assert.strictEqual(basic.monthlyEntryLimit, 100);
    assert.strictEqual(basic.maxStaffSeats, 1);
    assert.strictEqual(pro.priceInr, 299);
    assert.strictEqual(pro.monthlyEntryLimit, null);
    assert.strictEqual(pro.maxStaffSeats, 3);
    assert.strictEqual(growth.priceInr, 899);
    assert.strictEqual(growth.maxStaffSeats, 10);
    console.log('✓ Canonical plans verified (khata_basic, merchant_pro, growth_supply)');

    // 2. Staff Invite -> Accept -> RBAC Enforcement (CASHIER blocked from margins/billing, costPrice stripped)
    const ownerToken = signStaffToken({
      staffId: 'owner',
      storeId: 'store_1',
      phone: '+919876543210',
      role: 'OWNER',
    });

    const inviteRes = await request(
      baseUrl,
      'POST',
      '/api/stores/store_1/staff/invite',
      { name: 'Ravi Verma', phone: '+919811233445', role: 'CASHIER' },
      { Authorization: `Bearer ${ownerToken}` }
    );
    assert.strictEqual(inviteRes.status, 201, `Expected 201, got ${inviteRes.status}: ${inviteRes.raw}`);
    assert(inviteRes.body.inviteLink.includes('/invite/'), 'Invite link must be generated');
    assert(
      routedEvents.some(
        (e) => e.type === EventType.OUTBOUND_MESSAGE_READY && e.payload.phone === '+919811233445'
      ),
      'WhatsApp invite message must be routed to WhatsAppSender'
    );

    const inviteToken = inviteRes.body.staff.inviteToken;
    const acceptRes = await request(baseUrl, 'POST', '/api/staff/accept', {
      inviteToken,
      phone: '+919811233445',
    });
    assert.strictEqual(acceptRes.status, 200);
    assert.strictEqual(acceptRes.body.staff.status, 'ACTIVE');
    const cashierToken = acceptRes.body.token;
    assert(cashierToken, 'Accepting invite must issue a signed staff token');
    console.log('✓ Staff WhatsApp invite & acceptance verified');

    // Cashier accessing inventory should NOT see costPrice
    const cashierInvRes = await request(baseUrl, 'GET', '/api/stores/store_1/inventory', undefined, {
      Authorization: `Bearer ${cashierToken}`,
    });
    assert.strictEqual(cashierInvRes.status, 200);
    assert.strictEqual(cashierInvRes.body.inventory[0].costPrice, undefined, 'Cashier must never see costPrice');
    assert.strictEqual(cashierInvRes.body.inventory[0].sellPrice, 265);

    // Owner accessing inventory DOES see costPrice
    const ownerInvRes = await request(baseUrl, 'GET', '/api/stores/store_1/inventory', undefined, {
      Authorization: `Bearer ${ownerToken}`,
    });
    assert.strictEqual(ownerInvRes.status, 200);
    assert.strictEqual(ownerInvRes.body.inventory[0].costPrice, 210);

    // Cashier blocked (403) on margin analytics, subscription, and staff invite endpoints
    const cashierMargins = await request(
      baseUrl,
      'GET',
      '/api/stores/store_1/analytics/margins',
      undefined,
      { Authorization: `Bearer ${cashierToken}` }
    );
    assert.strictEqual(cashierMargins.status, 403, 'Cashier must receive 403 on margins endpoint');

    const cashierSub = await request(
      baseUrl,
      'GET',
      '/api/stores/store_1/subscription',
      undefined,
      { Authorization: `Bearer ${cashierToken}` }
    );
    assert.strictEqual(cashierSub.status, 403, 'Cashier must receive 403 on billing endpoint');

    const cashierInvite = await request(
      baseUrl,
      'POST',
      '/api/stores/store_1/staff/invite',
      { name: 'Unauthorized', phone: '+919999999999', role: 'VIEWER' },
      { Authorization: `Bearer ${cashierToken}` }
    );
    assert.strictEqual(cashierInvite.status, 403, 'Cashier must receive 403 on staff invite');
    console.log('✓ RBAC enforcement verified (costPrice hidden, 403 on margins/billing/staff)');

    // 3. Monthly Quota Guard: 100th entry succeeds, 101st returns HTTP 402 + WhatsApp upgrade notice
    const now = new Date();
    const monthKey = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    usageCounters.set(`store_1:${monthKey}`, {
      id: 'uc_1',
      storeId: 'store_1',
      monthKey,
      entriesCount: 99,
    });

    const sale100 = await request(
      baseUrl,
      'POST',
      '/api/sales',
      { storeId: 'store_1', amount: 150, mode: 'CASH' },
      { Authorization: `Bearer ${cashierToken}` }
    );
    assert.strictEqual(sale100.status, 201, '100th monthly entry on khata_basic must succeed');

    const sale101 = await request(
      baseUrl,
      'POST',
      '/api/sales',
      { storeId: 'store_1', amount: 200, mode: 'UPI' },
      { Authorization: `Bearer ${cashierToken}` }
    );
    assert.strictEqual(sale101.status, 402, '101st monthly entry on khata_basic must return HTTP 402');
    assert.strictEqual(sale101.body.code, 'QUOTA_EXCEEDED');
    assert(sale101.body.upgradeUrl, '402 response must include upgradeUrl');

    // WhatsApp BillParserAgent quota enforcement
    const billParser = new BillParserAgent(prisma, mockEventRouter);
    const prevEventsCount = routedEvents.length;
    await billParser.process({
      data: {
        id: 'evt_wa_101',
        type: EventType.WHATSAPP_MESSAGE_RECEIVED,
        source: EventSource.WHATSAPP,
        payload: {
          phone: '+919876543210',
          message: 'Sale ₹350 paid via cash',
          message_id: 'wamid_101',
        },
      },
    } as any);
    const newEvents = routedEvents.slice(prevEventsCount);
    assert(
      newEvents.some(
        (e) =>
          e.type === EventType.OUTBOUND_MESSAGE_READY &&
          e.payload.message.includes('Upgrade to Merchant Pro')
      ),
      'WhatsApp 101st entry must emit an upgrade notice instead of BILL_PARSED'
    );
    assert(
      !newEvents.some((e) => e.type === EventType.BILL_PARSED),
      'Blocked WhatsApp entry must not emit BILL_PARSED'
    );
    console.log('✓ Atomic 100-entry quota guard verified on web API (402) and WhatsApp agent');

    // 4. Razorpay Subscriptions Checkout + HMAC Verification lifts cap immediately
    const checkoutRes = await request(
      baseUrl,
      'POST',
      '/api/stores/store_1/subscription/checkout',
      { planKey: 'merchant_pro' },
      { Authorization: `Bearer ${ownerToken}` }
    );
    assert.strictEqual(checkoutRes.status, 201);
    const rzpSubId = checkoutRes.body.subscription_id;
    assert(rzpSubId, 'Checkout must return Razorpay subscription_id');

    const paymentId = 'pay_test_987654';
    const validPaymentSig = crypto
      .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET!)
      .update(`${paymentId}|${rzpSubId}`)
      .digest('hex');

    const verifyRes = await request(
      baseUrl,
      'POST',
      '/api/stores/store_1/subscription/verify',
      {
        razorpay_subscription_id: rzpSubId,
        razorpay_payment_id: paymentId,
        razorpay_signature: validPaymentSig,
        planKey: 'merchant_pro',
      },
      { Authorization: `Bearer ${ownerToken}` }
    );
    assert.strictEqual(verifyRes.status, 200);
    assert.strictEqual(verifyRes.body.subscription.status, 'ACTIVE');

    // Immediately verify 101st sale is now allowed on Merchant Pro!
    const saleAfterUpgrade = await request(
      baseUrl,
      'POST',
      '/api/sales',
      { storeId: 'store_1', amount: 250, mode: 'UPI' },
      { Authorization: `Bearer ${ownerToken}` }
    );
    assert.strictEqual(saleAfterUpgrade.status, 201, 'Upgrading to Merchant Pro must immediately lift 100-entry cap');
    console.log('✓ Razorpay Subscription checkout & HMAC verification verified (cap lifted immediately)');

    // 5. Period-end cancellation + Excel CSV Ledger Export
    const cancelRes = await request(
      baseUrl,
      'POST',
      '/api/stores/store_1/subscription/cancel',
      {},
      { Authorization: `Bearer ${ownerToken}` }
    );
    assert.strictEqual(cancelRes.status, 200);
    assert.strictEqual(cancelRes.body.subscription.cancelAtPeriodEnd, true);
    assert.strictEqual(cancelRes.body.subscription.status, 'ACTIVE');
    assert(cancelRes.body.subscription.currentPeriodEnd, 'Cancellation must preserve currentPeriodEnd');

    const exportRes = await request(
      baseUrl,
      'GET',
      '/api/stores/store_1/ledger/export',
      undefined,
      { Authorization: `Bearer ${ownerToken}` }
    );
    assert.strictEqual(exportRes.status, 200);
    assert(exportRes.raw.includes('Sale ID,Customer,Phone,Mode,Source,Amount (INR)'));
    assert(exportRes.raw.includes('Ramesh Singh'));
    console.log('✓ Period-end cancellation & Excel CSV ledger export verified');

    // 6. Webhook HMAC-SHA256 verification (rejects bad sig, reconciles valid sig)
    const webhookPayload = JSON.stringify({
      event: 'subscription.halted',
      payload: {
        subscription: {
          entity: {
            id: rzpSubId,
            current_start: Math.floor(Date.now() / 1000),
            current_end: Math.floor(Date.now() / 1000) + 86400 * 30,
          },
        },
      },
    });

    const badWebhook = await request(baseUrl, 'POST', '/api/webhooks/razorpay', webhookPayload, {
      'x-razorpay-signature': 'invalid_signature',
    });
    assert.strictEqual(badWebhook.status, 401, 'Invalid webhook signature must be rejected with 401');

    const goodWebhookSig = crypto
      .createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET!)
      .update(webhookPayload)
      .digest('hex');

    const goodWebhook = await request(baseUrl, 'POST', '/api/webhooks/razorpay', webhookPayload, {
      'x-razorpay-signature': goodWebhookSig,
    });
    assert.strictEqual(goodWebhook.status, 200);
    assert.strictEqual(goodWebhook.body.subscription.status, 'PAST_DUE');
    console.log('✓ Razorpay webhook HMAC-SHA256 verification & state reconciliation verified');

    // 7. Role update & Revoke seat
    const staffId = inviteRes.body.staff.id;
    const roleRes = await request(
      baseUrl,
      'PATCH',
      `/api/stores/store_1/staff/${staffId}/role`,
      { role: 'MANAGER' },
      { Authorization: `Bearer ${ownerToken}` }
    );
    assert.strictEqual(roleRes.status, 200);
    assert.strictEqual(roleRes.body.staff.role, 'MANAGER');

    const revokeRes = await request(
      baseUrl,
      'DELETE',
      `/api/stores/store_1/staff/${staffId}`,
      undefined,
      { Authorization: `Bearer ${ownerToken}` }
    );
    assert.strictEqual(revokeRes.status, 200);
    assert.strictEqual(revokeRes.body.staff.status, 'REVOKED');

    // Revoked token is immediately rejected with 403
    const revokedCall = await request(baseUrl, 'GET', '/api/stores/store_1/inventory', undefined, {
      Authorization: `Bearer ${cashierToken}`,
    });
    assert.strictEqual(revokedCall.status, 403, 'Revoked staff token must be rejected with 403');
    console.log('✓ Staff role update & immediate revocation verified');

    console.log('\n🎉 ALL RBAC, QUOTA & RAZORPAY SUBSCRIPTIONS TESTS PASSED!\n');
  } finally {
    server.close();
  }
}

runTests().catch((err) => {
  console.error('❌ RBAC & Subscriptions test failed:', err);
  process.exit(1);
});
