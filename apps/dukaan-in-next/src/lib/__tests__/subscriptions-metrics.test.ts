import assert from 'node:assert/strict';
import { test } from 'vitest';
import { PLAN_CATALOG, PLAN_IDS, CHECKOUT_PLAN_IDS, getPlanById } from '../plans';
import {
  computeConversionRate,
  computeShopMetricsDelta,
  applyMetricsDeltaInTransaction,
  reconcileGlobalMetrics,
} from '../metrics';
import {
  signInternalRequest,
  verifyInternalRequest,
  verifyCronSecret,
} from '../internal-auth';

test('canonical PLAN_CATALOG maps plans to monthly INR fees and features', () => {
  assert.deepEqual([...PLAN_IDS], ['free', 'basic', 'pro', 'enterprise']);
  assert.deepEqual([...CHECKOUT_PLAN_IDS], ['basic', 'pro']);
  assert.equal(PLAN_CATALOG.free.monthlyFeeInr, 0);
  assert.equal(PLAN_CATALOG.basic.monthlyFeeInr, 1999);
  assert.equal(PLAN_CATALOG.pro.monthlyFeeInr, 4999);
  assert.equal(getPlanById('unknown').id, 'free');
  assert.ok(PLAN_CATALOG.pro.features.includes('openwa_autopilot_marketing'));
});

test('computeShopMetricsDelta and applyMetricsDeltaInTransaction handle payment capture and manual edits', () => {
  // Trial -> Active Basic (1999 INR)
  const delta = computeShopMetricsDelta(
    { status: 'trial', mrr: 0 },
    { status: 'active', mrr: 1999 }
  );
  assert.deepEqual(delta, {
    mrrDelta: 1999,
    activeSubscriptionsDelta: 1,
    activeTrialsDelta: -1,
    churnedShopsDelta: 0,
    totalShopsDelta: 0,
  });

  // Apply to existing metrics/global doc
  let updatedPayload: Record<string, any> | undefined;
  const mockTransaction = {
    update: (_ref: any, payload: Record<string, any>) => {
      updatedPayload = payload;
    },
    set: () => {
      throw new Error('Expected update, not set');
    },
  } as any;

  const mockMetricsSnap = {
    exists: true,
    data: () => ({
      mrr: 5000,
      activeSubscriptions: 1,
      activeTrials: 3,
      churnedShops: 1,
      totalShops: 5,
    }),
  } as any;

  applyMetricsDeltaInTransaction(
    mockTransaction,
    {} as any,
    mockMetricsSnap,
    delta,
    { status: 'active', mrr: 1999 }
  );

  assert.ok(updatedPayload);
  // Active: 2, Trials: 2, Churned: 1 -> 2 / 5 = 40%
  assert.equal((updatedPayload as Record<string, any>).trialToPaidConversionRate, 40);

  // Zero-division conversion rate guard
  assert.equal(computeConversionRate(0, 0, 0), 0);
});

test('applyMetricsDeltaInTransaction initializes metrics/global when missing', () => {
  let setPayload: Record<string, any> | undefined;
  const mockTransaction = {
    set: (_ref: any, payload: Record<string, any>) => {
      setPayload = payload;
    },
    update: () => {
      throw new Error('Expected set, not update');
    },
  } as any;

  applyMetricsDeltaInTransaction(
    mockTransaction,
    {} as any,
    { exists: false } as any,
    computeShopMetricsDelta({ status: 'trial', mrr: 0 }, { status: 'active', mrr: 4999 }),
    { status: 'active', mrr: 4999 }
  );

  assert.ok(setPayload);
  const initialized = setPayload as Record<string, any>;
  assert.equal(initialized.mrr, 4999);
  assert.equal(initialized.activeSubscriptions, 1);
  assert.equal(initialized.totalShops, 1);
  assert.equal(initialized.trialToPaidConversionRate, 100);
});

test('verifyInternalRequest and verifyCronSecret enforce fail-closed authentication', () => {
  const secret = 'super-secret-internal-key';
  const path = '/api/internal/subscriptions/shop_123';
  const nowSec = 1700000000;

  const { timestamp, signature } = signInternalRequest(secret, 'GET', path, '', String(nowSec));
  const validHeaders = new Headers({
    'x-internal-timestamp': timestamp,
    'x-internal-signature': signature,
  });

  assert.equal(verifyInternalRequest(validHeaders, 'GET', path, '', secret, nowSec).ok, true);
  assert.equal(verifyInternalRequest(validHeaders, 'GET', path, '', secret, nowSec + 400).ok, false);
  assert.equal(verifyInternalRequest(new Headers(), 'GET', path, '', secret, nowSec).status, 401);
  assert.equal(verifyInternalRequest(validHeaders, 'GET', path, '', undefined, nowSec).status, 503);

  const cronHeaders = new Headers({ Authorization: 'Bearer cron-secret-123' });
  assert.equal(verifyCronSecret(cronHeaders, 'cron-secret-123').ok, true);
  assert.equal(verifyCronSecret(cronHeaders, 'wrong').status, 401);
  assert.equal(verifyCronSecret(cronHeaders, undefined).status, 503);
});

test('reconcileGlobalMetrics aggregates more than 500 shops across multiple cursor pages', async () => {
  // Generate 1,250 synthetic shops (700 active @ ₹1999, 400 trial @ ₹0, 150 cancelled @ ₹0)
  const allDocs = Array.from({ length: 1250 }, (_, idx) => {
    const id = `shop_${String(idx).padStart(4, '0')}`;
    const status = idx < 700 ? 'active' : idx < 1100 ? 'trial' : 'cancelled';
    const mrr = status === 'active' ? 1999 : 0;
    return { id, data: () => ({ status, mrr }) };
  });

  let writtenMetrics: Record<string, any> | undefined;

  const createQuery = (startIdx = 0, limitCount = 500) => ({
    orderBy: () => createQuery(startIdx, limitCount),
    limit: (n: number) => createQuery(startIdx, n),
    startAfter: (doc: { id: string }) => {
      const nextIdx = allDocs.findIndex((d) => d.id === doc.id) + 1;
      return createQuery(nextIdx, limitCount);
    },
    get: async () => {
      const slice = allDocs.slice(startIdx, startIdx + limitCount);
      return {
        empty: slice.length === 0,
        size: slice.length,
        docs: slice,
        forEach: (cb: (doc: any) => void) => slice.forEach(cb),
      };
    },
  });

  const mockDb = {
    collection: (name: string) => {
      if (name === 'shops') {
        return createQuery();
      }
      if (name === 'metrics') {
        return {
          doc: (docId: string) => ({
            set: async (payload: Record<string, any>) => {
              assert.equal(docId, 'global');
              writtenMetrics = payload;
            },
          }),
        };
      }
      throw new Error(`Unexpected collection ${name}`);
    },
  } as any;

  const result = await reconcileGlobalMetrics(mockDb, 500);

  assert.equal(result.success, true);
  assert.equal(result.shopsProcessed, 1250);
  assert.equal(result.pagesScanned, 3);
  assert.equal(result.activeSubscriptions, 700);
  assert.equal(result.activeTrials, 400);
  assert.equal(result.churnedShops, 150);
  assert.equal(result.mrr, 700 * 1999);
  assert.ok(writtenMetrics);
  const reconciled = writtenMetrics as Record<string, any>;
  assert.equal(reconciled.totalShops, 1250);
  assert.equal(reconciled.mrr, 700 * 1999);
});
