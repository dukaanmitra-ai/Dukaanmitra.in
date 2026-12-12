import { FieldPath, FieldValue } from 'firebase-admin/firestore';

export interface ReconcileMetricsResult {
  success: boolean;
  shopsProcessed: number;
  pagesScanned: number;
  mrr: number;
  activeSubscriptions: number;
  activeTrials: number;
  churnedShops: number;
  trialToPaidConversionRate: number;
}

/**
 * Scans all shop documents using Firestore cursor pagination so reconciliation
 * accurately aggregates more than 500 shops without truncation or timeouts.
 */
export async function reconcileGlobalMetrics(
  db: FirebaseFirestore.Firestore,
  pageSize: number = 500
): Promise<ReconcileMetricsResult> {
  const safePageSize = Math.max(1, Math.min(pageSize, 1000));
  let totalMrr = 0;
  let activeSubscriptions = 0;
  let activeTrials = 0;
  let churnedShops = 0;
  let totalShops = 0;
  let pagesScanned = 0;
  let lastDoc: FirebaseFirestore.QueryDocumentSnapshot | null = null;

  while (true) {
    let query = db
      .collection('shops')
      .orderBy(FieldPath.documentId())
      .limit(safePageSize);

    if (lastDoc) {
      query = query.startAfter(lastDoc);
    }

    const shopsSnapshot = await query.get();
    if (shopsSnapshot.empty) {
      break;
    }

    pagesScanned++;
    totalShops += shopsSnapshot.size;

    shopsSnapshot.forEach((doc) => {
      const data = doc.data();
      if (data.status === 'active') activeSubscriptions++;
      if (data.status === 'trial') activeTrials++;
      if (data.status === 'cancelled') churnedShops++;
      totalMrr += normalizeMrr(data.mrr);
    });

    if (shopsSnapshot.size < safePageSize) {
      break;
    }

    lastDoc = shopsSnapshot.docs[shopsSnapshot.docs.length - 1];
  }

  const conversionRate = computeConversionRate(
    activeSubscriptions,
    activeTrials,
    churnedShops
  );

  const metricsDoc = db.collection('metrics').doc('global');
  await metricsDoc.set({
    id: 'global',
    version: 1,
    mrr: totalMrr,
    activeSubscriptions,
    activeTrials,
    churnedShops,
    totalShops,
    trialToPaidConversionRate: conversionRate,
    updatedAt: FieldValue.serverTimestamp(),
  });

  return {
    success: true,
    shopsProcessed: totalShops,
    pagesScanned,
    mrr: totalMrr,
    activeSubscriptions,
    activeTrials,
    churnedShops,
    trialToPaidConversionRate: conversionRate,
  };
}

export interface ShopMetricsSnapshot {
  status?: string | null;
  mrr?: number | null;
}

export interface GlobalMetricsDeltas {
  mrrDelta: number;
  activeSubscriptionsDelta: number;
  activeTrialsDelta: number;
  churnedShopsDelta: number;
  totalShopsDelta: number;
}

export interface GlobalMetricsCounters {
  mrr: number;
  activeSubscriptions: number;
  activeTrials: number;
  churnedShops: number;
  totalShops: number;
}

export function normalizeMrr(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return 0;
  }
  return value;
}

export function computeConversionRate(
  activeSubscriptions: number,
  activeTrials: number,
  churnedShops: number
): number {
  const safeActive = Math.max(0, activeSubscriptions);
  const safeTrials = Math.max(0, activeTrials);
  const safeChurned = Math.max(0, churnedShops);
  const denominator = safeActive + safeTrials + safeChurned;
  if ((safeActive + safeChurned) <= 0 || denominator <= 0) {
    return 0;
  }
  return (safeActive / denominator) * 100;
}

export function computeShopMetricsDelta(
  previous: ShopMetricsSnapshot | null,
  next: ShopMetricsSnapshot
): GlobalMetricsDeltas {
  const prevStatus = previous?.status ?? null;
  const nextStatus = next.status ?? null;
  const prevMrr = previous ? normalizeMrr(previous.mrr) : 0;
  const nextMrr = normalizeMrr(next.mrr);

  return {
    mrrDelta: nextMrr - prevMrr,
    activeSubscriptionsDelta:
      (nextStatus === 'active' ? 1 : 0) - (prevStatus === 'active' ? 1 : 0),
    activeTrialsDelta:
      (nextStatus === 'trial' ? 1 : 0) - (prevStatus === 'trial' ? 1 : 0),
    churnedShopsDelta:
      (nextStatus === 'cancelled' ? 1 : 0) - (prevStatus === 'cancelled' ? 1 : 0),
    totalShopsDelta: previous ? 0 : 1,
  };
}

export function hasMetricsDelta(delta: GlobalMetricsDeltas): boolean {
  return (
    delta.mrrDelta !== 0 ||
    delta.activeSubscriptionsDelta !== 0 ||
    delta.activeTrialsDelta !== 0 ||
    delta.churnedShopsDelta !== 0 ||
    delta.totalShopsDelta !== 0
  );
}

/**
 * Applies atomic FieldValue.increment deltas to `metrics/global` inside an active
 * Firestore transaction, or initializes `metrics/global` if it does not yet exist.
 */
export function applyMetricsDeltaInTransaction(
  transaction: FirebaseFirestore.Transaction,
  metricsRef: FirebaseFirestore.DocumentReference,
  metricsSnap: FirebaseFirestore.DocumentSnapshot,
  delta: GlobalMetricsDeltas,
  nextShopFallback: ShopMetricsSnapshot
): void {
  if (!metricsSnap.exists) {
    const initialMrr = normalizeMrr(nextShopFallback.mrr);
    const initialActive = nextShopFallback.status === 'active' ? 1 : 0;
    const initialTrials = nextShopFallback.status === 'trial' ? 1 : 0;
    const initialChurned = nextShopFallback.status === 'cancelled' ? 1 : 0;
    const conversionRate = computeConversionRate(
      initialActive,
      initialTrials,
      initialChurned
    );

    transaction.set(metricsRef, {
      id: 'global',
      version: 1,
      mrr: initialMrr,
      activeSubscriptions: initialActive,
      activeTrials: initialTrials,
      churnedShops: initialChurned,
      totalShops: 1,
      trialToPaidConversionRate: conversionRate,
      updatedAt: FieldValue.serverTimestamp(),
    });
    return;
  }

  if (!hasMetricsDelta(delta)) {
    return;
  }

  const current = metricsSnap.data() ?? {};
  const nextActive = Math.max(
    0,
    (typeof current.activeSubscriptions === 'number' ? current.activeSubscriptions : 0) +
      delta.activeSubscriptionsDelta
  );
  const nextTrials = Math.max(
    0,
    (typeof current.activeTrials === 'number' ? current.activeTrials : 0) +
      delta.activeTrialsDelta
  );
  const nextChurned = Math.max(
    0,
    (typeof current.churnedShops === 'number' ? current.churnedShops : 0) +
      delta.churnedShopsDelta
  );
  const nextConversionRate = computeConversionRate(nextActive, nextTrials, nextChurned);

  const updatePayload: Record<string, unknown> = {
    mrr: FieldValue.increment(delta.mrrDelta),
    activeSubscriptions: FieldValue.increment(delta.activeSubscriptionsDelta),
    activeTrials: FieldValue.increment(delta.activeTrialsDelta),
    churnedShops: FieldValue.increment(delta.churnedShopsDelta),
    trialToPaidConversionRate: nextConversionRate,
    updatedAt: FieldValue.serverTimestamp(),
  };

  if (delta.totalShopsDelta !== 0) {
    updatePayload.totalShops = FieldValue.increment(delta.totalShopsDelta);
  }

  transaction.update(metricsRef, updatePayload);
}
