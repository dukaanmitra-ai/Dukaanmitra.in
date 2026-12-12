import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  aggregateGlobalMetrics,
  computeLinearProjection30d,
  isVerifiedActiveSubscription,
} from '../src/ai/flows/metrics-aggregator-core.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * In-memory Firestore mock supporting:
 * - collection('shops').orderBy('__name__').limit(n).startAfter(doc).get()
 * - collection('metrics').doc('daily').collection('snapshots').doc(date).get()/set()
 * - collection('metrics').doc('daily').collection('snapshots').orderBy('date', 'asc').get()
 * - collection('metrics').doc('global').set()
 */
class MockFirestore {
  constructor() {
    this.collections = new Map();
    this.queryLog = [];
  }

  _getColMap(pathKey) {
    if (!this.collections.has(pathKey)) {
      this.collections.set(pathKey, new Map());
    }
    return this.collections.get(pathKey);
  }

  seed(pathKey, docId, data) {
    this._getColMap(pathKey).set(docId, structuredClone(data));
  }

  getDocData(pathKey, docId) {
    return this._getColMap(pathKey).get(docId);
  }

  collection(name) {
    return this._makeCollectionRef(name);
  }

  _makeCollectionRef(pathKey) {
    const self = this;

    const makeQuery = (state) => ({
      orderBy(field, direction = 'asc') {
        return makeQuery({ ...state, orderByField: field, orderByDir: direction });
      },
      limit(n) {
        return makeQuery({ ...state, limitVal: n });
      },
      startAfter(docSnap) {
        return makeQuery({ ...state, startAfterId: docSnap.id });
      },
      async get() {
        const colMap = self._getColMap(pathKey);
        let entries = Array.from(colMap.entries()).map(([id, data]) => ({
          id,
          exists: true,
          data: () => structuredClone(data),
        }));

        if (state.orderByField === '__name__' || !state.orderByField) {
          entries.sort((a, b) => a.id.localeCompare(b.id));
        } else {
          entries.sort((a, b) => {
            const av = String(a.data()[state.orderByField] ?? '');
            const bv = String(b.data()[state.orderByField] ?? '');
            return state.orderByDir === 'desc' ? bv.localeCompare(av) : av.localeCompare(bv);
          });
        }

        if (state.startAfterId) {
          const idx = entries.findIndex((e) => e.id === state.startAfterId);
          entries = idx >= 0 ? entries.slice(idx + 1) : [];
        }

        if (typeof state.limitVal === 'number') {
          entries = entries.slice(0, state.limitVal);
        }

        self.queryLog.push({ pathKey, ...state, returned: entries.length });
        return {
          empty: entries.length === 0,
          size: entries.length,
          docs: entries,
        };
      },
    });

    const baseQuery = makeQuery({});
    return {
      ...baseQuery,
      doc(id) {
        return {
          async get() {
            const data = self._getColMap(pathKey).get(id);
            return {
              id,
              exists: data !== undefined,
              data: () => (data !== undefined ? structuredClone(data) : undefined),
            };
          },
          async set(data) {
            self._getColMap(pathKey).set(id, structuredClone(data));
          },
          collection(subName) {
            return self._makeCollectionRef(`${pathKey}/${id}/${subName}`);
          },
        };
      },
    };
  }
}

test('paginates across > 500 seeded Firestore shops, filters verified subscriptions, and preserves daily snapshots', async () => {
  const db = new MockFirestore();
  const futurePaidTill = '2027-06-01T00:00:00Z';
  const expiredPaidTill = '2026-01-01T00:00:00Z';

  // Seed 1,250 shops (> 500 limit, 3 pages of 500/500/250):
  // - 800 verified active paid shops (₹599 each) => MRR = 479,200
  // - 100 active free-tier shops (must NOT count as paid activeSubscriptions or MRR)
  // - 50 active shops with expired paid_till (must NOT count)
  // - 50 active shops with subscriptionVerified: false (must NOT count)
  // - 150 trial shops (even if stale mrr present, must NOT count in MRR)
  // - 100 cancelled shops (even if stale mrr present, must NOT count in MRR)
  for (let i = 0; i < 1250; i++) {
    const id = `shop_${String(i).padStart(4, '0')}`;
    if (i < 800) {
      db.seed('shops', id, { status: 'active', plan: 'pro', mrr: 599, paid_till: futurePaidTill });
    } else if (i < 900) {
      db.seed('shops', id, { status: 'active', plan: 'free', mrr: 0 });
    } else if (i < 950) {
      db.seed('shops', id, { status: 'active', plan: 'pro', mrr: 599, paid_till: expiredPaidTill });
    } else if (i < 1000) {
      db.seed('shops', id, { status: 'active', plan: 'pro', mrr: 599, subscriptionVerified: false });
    } else if (i < 1150) {
      db.seed('shops', id, { status: 'trial', plan: 'basic', mrr: 299 });
    } else {
      db.seed('shops', id, { status: 'cancelled', plan: 'pro', mrr: 599 });
    }
  }

  // Run Day 1 (first snapshot — no prior history -> trends must be not_measured)
  const day1 = await aggregateGlobalMetrics(db, {
    pageSize: 500,
    snapshotDate: '2026-12-01',
    now: new Date('2026-12-01T12:00:00Z'),
  });

  assert.equal(day1.success, true);
  assert.equal(day1.shopsProcessed, 1250);
  assert.equal(day1.pagesProcessed, 3);
  assert.equal(day1.dailySnapshotCreated, true);
  assert.equal(day1.globalMetrics.mrr, 800 * 599);
  assert.equal(day1.globalMetrics.activeSubscriptions, 800);
  assert.equal(day1.globalMetrics.activeTrials, 150);
  assert.equal(day1.globalMetrics.churnedShops, 100);
  assert.equal(day1.globalMetrics.totalShops, 1250);
  assert.equal(day1.globalMetrics.mrrTrend, 'not_measured');
  assert.equal(day1.globalMetrics.projected30dMrr, null);
  assert.equal(day1.globalMetrics.snapshotCount, 1);

  // Re-running Day 1 must NOT overwrite the existing Day 1 daily snapshot (append-only)
  db.seed('shops', 'shop_9999', { status: 'active', plan: 'pro', mrr: 599, paid_till: futurePaidTill });
  const day1Repeat = await aggregateGlobalMetrics(db, {
    pageSize: 500,
    snapshotDate: '2026-12-01',
    now: new Date('2026-12-01T18:00:00Z'),
  });
  assert.equal(day1Repeat.dailySnapshotCreated, false);
  const preservedDay1 = db.getDocData('metrics/daily/snapshots', '2026-12-01');
  assert.equal(preservedDay1.mrr, 800 * 599);

  // Run Day 2 with 10 more verified active shops => MRR increases by 10 * 599 (+5990)
  for (let j = 0; j < 9; j++) {
    db.seed('shops', `shop_day2_${j}`, {
      status: 'active',
      plan: 'pro',
      mrr: 599,
      paid_till: futurePaidTill,
    });
  }
  const day2 = await aggregateGlobalMetrics(db, {
    pageSize: 500,
    snapshotDate: '2026-12-02',
    now: new Date('2026-12-02T12:00:00Z'),
  });

  assert.equal(day2.dailySnapshotCreated, true);
  assert.equal(day2.shopsProcessed, 1260);
  assert.equal(day2.globalMetrics.mrr, 810 * 599);
  assert.equal(day2.globalMetrics.mrrDelta, 10 * 599);
  assert.equal(day2.globalMetrics.mrrTrend, 'up');
  assert.equal(day2.globalMetrics.snapshotCount, 2);
  assert.equal(day2.globalMetrics.baselineDate, '2026-12-01');
  assert.equal(day2.globalMetrics.latestSnapshotDate, '2026-12-02');
  // Day 0: 479,200, Day 1: 485,190 -> slope = +5990/day -> Day 31: 485,190 + 30*5990 = 664,890
  assert.equal(day2.globalMetrics.projected30dMrr, 664890);

  // Confirm Day 1 snapshot is still preserved untouched alongside Day 2
  assert.equal(db.getDocData('metrics/daily/snapshots', '2026-12-01').mrr, 479200);
  assert.equal(db.getDocData('metrics/daily/snapshots', '2026-12-02').mrr, 485190);
});

test('isVerifiedActiveSubscription and computeLinearProjection30d edge cases', () => {
  const ref = new Date('2026-12-01T00:00:00Z');
  assert.equal(isVerifiedActiveSubscription({ status: 'active', plan: 'pro', mrr: 599 }, ref), true);
  assert.equal(isVerifiedActiveSubscription({ status: 'active', plan: 'free', mrr: 0 }, ref), false);
  assert.equal(isVerifiedActiveSubscription({ status: 'cancelled', plan: 'pro', mrr: 599 }, ref), false);

  const emptyProj = computeLinearProjection30d([{ date: '2026-12-01', mrr: 1000 }]);
  assert.equal(emptyProj.projected30dMrr, null);

  const linearProj = computeLinearProjection30d([
    { date: '2026-12-01', mrr: 1000 },
    { date: '2026-12-02', mrr: 1100 },
    { date: '2026-12-03', mrr: 1200 },
  ]);
  assert.equal(linearProj.projected30dMrr, 4200);
});

test('SAP revenue page has zero hardcoded MRR stability or static trend labels', () => {
  const revenuePagePath = path.resolve(
    __dirname,
    '../src/app/[locale]/SAP/revenue/page.tsx'
  );
  const content = fs.readFileSync(revenuePagePath, 'utf-8');
  assert.equal(content.includes('MRR is stable.'), false, 'Must not contain hardcoded "MRR is stable."');
  assert.equal(/trend:\s*["']up["']/.test(content), false, 'Must not contain hardcoded trend: "up"');
  assert.equal(/trend:\s*["']stable["']/.test(content), false, 'Must not contain hardcoded trend: "stable"');
  assert.equal(content.includes('Not yet measured'), true, 'Must include explicit not-yet-measured state');
});
