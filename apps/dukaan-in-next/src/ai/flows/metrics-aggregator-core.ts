import type { DailyMetricsSnapshot, GlobalMetrics, MetricTrend } from '@/docs/backend-types';

export interface FirestoreDocSnapLike {
  id: string;
  exists?: boolean;
  data(): Record<string, any> | undefined;
}

export interface FirestoreQuerySnapLike {
  empty: boolean;
  size: number;
  docs: FirestoreDocSnapLike[];
}

export interface FirestoreQueryLike {
  orderBy(field: string, direction?: 'asc' | 'desc'): FirestoreQueryLike;
  limit(n: number): FirestoreQueryLike;
  startAfter(doc: FirestoreDocSnapLike): FirestoreQueryLike;
  get(): Promise<FirestoreQuerySnapLike>;
}

export interface FirestoreDocRefLike {
  get(): Promise<FirestoreDocSnapLike>;
  set(data: Record<string, any>, options?: { merge?: boolean }): Promise<any>;
  collection(name: string): FirestoreCollectionLike;
}

export interface FirestoreCollectionLike extends FirestoreQueryLike {
  doc(id: string): FirestoreDocRefLike;
}

export interface FirestoreDbLike {
  collection(name: string): FirestoreCollectionLike;
}

export interface AggregateOptions {
  pageSize?: number;
  snapshotDate?: string; // YYYY-MM-DD (UTC)
  now?: Date;
  serverTimestamp?: () => any;
}

export interface AggregateResult {
  success: boolean;
  shopsProcessed: number;
  pagesProcessed: number;
  snapshotDate: string;
  dailySnapshotCreated: boolean;
  globalMetrics: GlobalMetrics;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function toUtcDateString(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function parseTimestampMs(value: any): number | null {
  if (!value) return null;
  if (typeof value === 'number') return value;
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : parsed;
  }
  if (typeof value.toDate === 'function') {
    const dt = value.toDate();
    return dt instanceof Date ? dt.getTime() : null;
  }
  if (typeof value._seconds === 'number') {
    return value._seconds * 1000;
  }
  return null;
}

/**
 * Filters for verified active paid subscriptions so unpaid/free/trial/cancelled/expired
 * shops do not inflate MRR or active subscription counts.
 */
export function isVerifiedActiveSubscription(
  shopData: Record<string, any> | undefined,
  referenceDate: Date = new Date()
): boolean {
  if (!shopData) return false;
  if (shopData.status !== 'active') return false;
  if (shopData.plan === 'free') return false;
  if (shopData.subscriptionVerified === false) return false;
  if (typeof shopData.mrr !== 'number' || !Number.isFinite(shopData.mrr) || shopData.mrr <= 0) {
    return false;
  }
  if (shopData.paid_till !== undefined && shopData.paid_till !== null) {
    const paidTillMs = parseTimestampMs(shopData.paid_till);
    if (paidTillMs !== null && paidTillMs < referenceDate.getTime()) {
      return false;
    }
  }
  return true;
}

export function computeMetricTrend(delta: number | null): MetricTrend {
  if (delta === null || !Number.isFinite(delta)) return 'not_measured';
  if (delta > 0.005) return 'up';
  if (delta < -0.005) return 'down';
  return 'flat';
}

export function computeGrowthPct(current: number, previous: number): number | null {
  const delta = current - previous;
  if (previous > 0) {
    return round2((delta / previous) * 100);
  }
  if (delta === 0) return 0;
  return null;
}

/**
 * Deterministic OLS linear regression over daily MRR snapshots to compute a 30-day
 * projected MRR. Returns null when fewer than 2 daily snapshots exist.
 */
export function computeLinearProjection30d(
  snapshots: Array<Pick<DailyMetricsSnapshot, 'date' | 'mrr'>>
): {
  projected30dMrr: number | null;
  projected30dDelta: number | null;
  projected30dGrowthPct: number | null;
} {
  if (snapshots.length < 2) {
    return {
      projected30dMrr: null,
      projected30dDelta: null,
      projected30dGrowthPct: null,
    };
  }

  const sorted = [...snapshots].sort((a, b) => a.date.localeCompare(b.date));
  const baseMs = Date.parse(`${sorted[0].date}T00:00:00Z`);
  const xs = sorted.map((s) => (Date.parse(`${s.date}T00:00:00Z`) - baseMs) / 86_400_000);
  const ys = sorted.map((s) => Number(s.mrr || 0));

  const n = xs.length;
  const meanX = xs.reduce((acc, x) => acc + x, 0) / n;
  const meanY = ys.reduce((acc, y) => acc + y, 0) / n;

  let num = 0;
  let denom = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX;
    num += dx * (ys[i] - meanY);
    denom += dx * dx;
  }

  const slope = denom > 0 ? num / denom : 0;
  const intercept = meanY - slope * meanX;
  const currentMrr = ys[n - 1];
  const projected30dMrr = round2(Math.max(0, intercept + slope * (xs[n - 1] + 30)));
  const projected30dDelta = round2(projected30dMrr - currentMrr);
  const projected30dGrowthPct = computeGrowthPct(projected30dMrr, currentMrr);

  return {
    projected30dMrr,
    projected30dDelta,
    projected30dGrowthPct,
  };
}

/**
 * Paginates through ALL documents in `shops` using `startAfter` cursor pagination,
 * filters for verified active subscriptions, writes an append-only daily snapshot at
 * `metrics/daily/snapshots/{YYYY-MM-DD}`, and updates `metrics/global` with computed
 * deltas, trends, and deterministic 30-day MRR forecast.
 */
export async function aggregateGlobalMetrics(
  db: FirestoreDbLike,
  options: AggregateOptions = {}
): Promise<AggregateResult> {
  const pageSize = options.pageSize ?? 500;
  const now = options.now ?? new Date();
  const snapshotDate = options.snapshotDate ?? toUtcDateString(now);
  const timestampValue = options.serverTimestamp ? options.serverTimestamp() : now.toISOString();

  let totalMrr = 0;
  let activeSubscriptions = 0;
  let activeTrials = 0;
  let churnedShops = 0;
  let totalShops = 0;
  let pagesProcessed = 0;

  let lastDoc: FirestoreDocSnapLike | null = null;

  while (true) {
    let query = db.collection('shops').orderBy('__name__').limit(pageSize);
    if (lastDoc) {
      query = query.startAfter(lastDoc);
    }

    const pageSnapshot = await query.get();
    if (pageSnapshot.empty) {
      break;
    }

    pagesProcessed++;
    totalShops += pageSnapshot.size;

    for (const docSnap of pageSnapshot.docs) {
      const data = docSnap.data();
      if (!data) continue;

      if (isVerifiedActiveSubscription(data, now)) {
        activeSubscriptions++;
        totalMrr += data.mrr;
      } else if (data.status === 'trial') {
        activeTrials++;
      } else if (data.status === 'cancelled') {
        churnedShops++;
      }
    }

    if (pageSnapshot.size < pageSize) {
      break;
    }
    lastDoc = pageSnapshot.docs[pageSnapshot.docs.length - 1];
  }

  totalMrr = round2(totalMrr);
  const denom = activeSubscriptions + activeTrials + churnedShops;
  const conversionRate =
    activeSubscriptions + churnedShops > 0 && denom > 0
      ? round2((activeSubscriptions / denom) * 100)
      : 0;

  // Append-only daily snapshot at metrics/daily/snapshots/{YYYY-MM-DD}
  const dailySnapshotsCol = db.collection('metrics').doc('daily').collection('snapshots');
  const todayDocRef = dailySnapshotsCol.doc(snapshotDate);
  const existingToday = await todayDocRef.get();
  let dailySnapshotCreated = false;

  const todaySnapshot: DailyMetricsSnapshot = {
    id: snapshotDate,
    date: snapshotDate,
    version: 2,
    mrr: totalMrr,
    activeSubscriptions,
    activeTrials,
    churnedShops,
    totalShops,
    trialToPaidConversionRate: conversionRate,
    createdAt: timestampValue,
  };

  if (!existingToday.exists) {
    await todayDocRef.set(todaySnapshot);
    dailySnapshotCreated = true;
  }

  // Load historical daily snapshots (ordered chronologically) to compute real deltas & 30d forecast
  const historySnap = await dailySnapshotsCol.orderBy('date', 'asc').get();
  const snapshots: DailyMetricsSnapshot[] = historySnap.docs
    .map((d) => {
      const data = d.data() || {};
      return {
        id: d.id,
        date: data.date || d.id,
        version: data.version ?? 2,
        mrr: Number(data.mrr ?? 0),
        activeSubscriptions: Number(data.activeSubscriptions ?? 0),
        activeTrials: Number(data.activeTrials ?? 0),
        churnedShops: Number(data.churnedShops ?? 0),
        totalShops: Number(data.totalShops ?? 0),
        trialToPaidConversionRate: Number(data.trialToPaidConversionRate ?? 0),
        createdAt: data.createdAt,
      };
    })
    .sort((a, b) => a.date.localeCompare(b.date));

  const snapshotCount = snapshots.length;
  const previousSnapshot = snapshotCount >= 2 ? snapshots[snapshotCount - 2] : null;
  const latestSnapshot = snapshotCount >= 1 ? snapshots[snapshotCount - 1] : todaySnapshot;

  const mrrDelta = previousSnapshot ? round2(totalMrr - previousSnapshot.mrr) : null;
  const mrrGrowthPct = previousSnapshot ? computeGrowthPct(totalMrr, previousSnapshot.mrr) : null;
  const mrrTrend = computeMetricTrend(mrrDelta);

  const activeSubscriptionsDelta = previousSnapshot
    ? activeSubscriptions - previousSnapshot.activeSubscriptions
    : null;
  const activeSubscriptionsGrowthPct = previousSnapshot
    ? computeGrowthPct(activeSubscriptions, previousSnapshot.activeSubscriptions)
    : null;
  const activeSubscriptionsTrend = computeMetricTrend(activeSubscriptionsDelta);

  const conversionRateDelta = previousSnapshot
    ? round2(conversionRate - previousSnapshot.trialToPaidConversionRate)
    : null;
  const conversionRateTrend = computeMetricTrend(conversionRateDelta);

  const totalShopsDelta = previousSnapshot ? totalShops - previousSnapshot.totalShops : null;
  const totalShopsGrowthPct = previousSnapshot
    ? computeGrowthPct(totalShops, previousSnapshot.totalShops)
    : null;
  const totalShopsTrend = computeMetricTrend(totalShopsDelta);

  const forecast = computeLinearProjection30d(snapshots);

  const globalMetrics: GlobalMetrics = {
    id: 'global',
    version: 2,
    mrr: totalMrr,
    activeSubscriptions,
    activeTrials,
    churnedShops,
    totalShops,
    trialToPaidConversionRate: conversionRate,
    updatedAt: timestampValue,
    mrrDelta,
    mrrGrowthPct,
    mrrTrend,
    activeSubscriptionsDelta,
    activeSubscriptionsGrowthPct,
    activeSubscriptionsTrend,
    conversionRateDelta,
    conversionRateTrend,
    totalShopsDelta,
    totalShopsGrowthPct,
    totalShopsTrend,
    projected30dMrr: forecast.projected30dMrr,
    projected30dDelta: forecast.projected30dDelta,
    projected30dGrowthPct: forecast.projected30dGrowthPct,
    snapshotCount,
    baselineDate: previousSnapshot ? previousSnapshot.date : null,
    latestSnapshotDate: latestSnapshot.date,
  };

  await db.collection('metrics').doc('global').set(globalMetrics);

  return {
    success: true,
    shopsProcessed: totalShops,
    pagesProcessed,
    snapshotDate,
    dailySnapshotCreated,
    globalMetrics,
  };
}
