
'use server';

import { ai } from '@/ai/genkit';
import { z } from 'zod';
import { adminDb } from '@/lib/firebase-admin';
import { AggregateField, FieldValue } from 'firebase-admin/firestore';

export interface MrrSnapshotRecord {
  id: string;
  periodKey: string;
  mrr: number;
  previousMrr: number;
  forecastedMrr: number;
  varianceAmount: number;
  variancePct: number;
  nextPeriodForecastMrr: number;
  activeSubscriptions: number;
  activeTrials: number;
  churnedShops: number;
  totalShops: number;
  trialToPaidConversionRate: number;
}

const MetricsAggregatorInputSchema = z
  .object({
    periodKey: z.string().optional(),
  })
  .optional();

function buildDefaultPeriodKey(now: Date = new Date()): string {
  const iso = now.toISOString().replace(/[:.]/g, '-');
  const suffix = Math.random().toString(36).slice(2, 6);
  return `${iso}_${suffix}`;
}

/**
 * Pure/injectable metrics aggregation logic so both the Genkit flow and unit tests
 * can run against Firestore (using server-side aggregation queries) or an in-memory mock Firestore.
 */
export async function runMetricsAggregation(
  db: any = adminDb,
  options?: { periodKey?: string; timestampFactory?: () => any }
): Promise<{
  success: boolean;
  shopsProcessed: number;
  periodKey: string;
  snapshot: MrrSnapshotRecord;
}> {
  const getTimestamp = options?.timestampFactory ?? (() => FieldValue.serverTimestamp());
  const shopsCollection = db.collection('shops');

  let totalMrr = 0;
  let activeSubscriptions = 0;
  let activeTrials = 0;
  let churnedShops = 0;
  let totalShops = 0;

  if (
    typeof shopsCollection.count === 'function' &&
    typeof shopsCollection.where === 'function' &&
    typeof shopsCollection.where('status', '==', 'active').aggregate === 'function'
  ) {
    const [totalSnap, activeSnap, trialSnap, churnedSnap] = await Promise.all([
      shopsCollection.count().get(),
      shopsCollection
        .where('status', '==', 'active')
        .aggregate({
          count: AggregateField.count(),
          mrr: AggregateField.sum('mrr'),
        })
        .get(),
      shopsCollection.where('status', '==', 'trial').count().get(),
      shopsCollection.where('status', '==', 'cancelled').count().get(),
    ]);

    totalShops = totalSnap.data().count;
    activeSubscriptions = activeSnap.data().count;
    totalMrr = Number(activeSnap.data().mrr ?? 0);
    activeTrials = trialSnap.data().count;
    churnedShops = churnedSnap.data().count;
  } else {
    const shopsSnapshot = await shopsCollection.limit(500).get();
    totalShops = shopsSnapshot.size;
    shopsSnapshot.forEach((docSnap: any) => {
      const data = docSnap.data();
      if (data.status === 'active') {
        activeSubscriptions++;
        if (typeof data.mrr === 'number' && Number.isFinite(data.mrr)) totalMrr += data.mrr;
      }
      if (data.status === 'trial') activeTrials++;
      if (data.status === 'cancelled') churnedShops++;
    });
  }

  const funnelTotal = activeSubscriptions + activeTrials + churnedShops;
  const conversionRate =
    activeSubscriptions + churnedShops > 0 && funnelTotal > 0
      ? (activeSubscriptions / funnelTotal) * 100
      : 0;

  const metricsDoc = db.collection('metrics').doc('global');
  const snapshotsCollection = metricsDoc.collection('mrr_snapshots');

  // Read the most recent prior snapshot to compute forecast-vs-actual variance
  let previousMrr = totalMrr;
  let forecastedMrr = totalMrr;
  try {
    let prevQuery = snapshotsCollection;
    if (typeof prevQuery.orderBy === 'function') {
      prevQuery = prevQuery.orderBy('capturedAtMs', 'desc');
    }
    if (typeof prevQuery.limit === 'function') {
      prevQuery = prevQuery.limit(1);
    }
    const prevSnap = await prevQuery.get();
    if (prevSnap && prevSnap.docs && prevSnap.docs.length > 0) {
      const prevData = prevSnap.docs[0].data() || {};
      if (typeof prevData.mrr === 'number' && Number.isFinite(prevData.mrr)) {
        previousMrr = prevData.mrr;
      }
      if (
        typeof prevData.nextPeriodForecastMrr === 'number' &&
        Number.isFinite(prevData.nextPeriodForecastMrr)
      ) {
        forecastedMrr = prevData.nextPeriodForecastMrr;
      } else {
        forecastedMrr = previousMrr;
      }
    }
  } catch (err) {
    console.warn('[MetricsAggregator] Could not load previous MRR snapshot:', err);
  }

  const varianceAmount = Number((totalMrr - forecastedMrr).toFixed(2));
  const variancePct =
    forecastedMrr > 0
      ? Number((((totalMrr - forecastedMrr) / forecastedMrr) * 100).toFixed(2))
      : 0;

  // Dampened trend-adjusted projection for the next period
  const growthDelta = totalMrr - previousMrr;
  const nextPeriodForecastMrr = Number(
    Math.max(0, totalMrr + growthDelta * 0.5).toFixed(2)
  );

  const periodKey = options?.periodKey?.trim() || buildDefaultPeriodKey();
  const capturedAtMs = Date.now();

  const snapshotRecord: MrrSnapshotRecord = {
    id: periodKey,
    periodKey,
    mrr: totalMrr,
    previousMrr,
    forecastedMrr,
    varianceAmount,
    variancePct,
    nextPeriodForecastMrr,
    activeSubscriptions,
    activeTrials,
    churnedShops,
    totalShops,
    trialToPaidConversionRate: conversionRate,
  };

  // Write period-keyed snapshot without overwriting prior periods
  await snapshotsCollection.doc(periodKey).set({
    ...snapshotRecord,
    capturedAtMs,
    capturedAt: getTimestamp(),
  });

  // Update summary doc `metrics/global`
  await metricsDoc.set(
    {
      id: 'global',
      version: 1,
      mrr: totalMrr,
      activeSubscriptions,
      activeTrials,
      churnedShops,
      totalShops,
      trialToPaidConversionRate: conversionRate,
      lastPeriodKey: periodKey,
      lastVarianceAmount: varianceAmount,
      lastVariancePct: variancePct,
      nextPeriodForecastMrr,
      updatedAt: getTimestamp(),
    },
    { merge: true }
  );

  return {
    success: true,
    shopsProcessed: totalShops,
    periodKey,
    snapshot: snapshotRecord,
  };
}

/**
 * Platform-wide metrics aggregator.
 * Calculates MRR, shop counts, conversion rates, and persists historical MRR snapshots
 * with forecast-vs-actual variance deltas under `metrics/global/mrr_snapshots/{periodKey}`.
 */
const metricsAggregatorFlow = ai.defineFlow(
  {
    name: 'metricsAggregatorFlow',
    inputSchema: MetricsAggregatorInputSchema,
    outputSchema: z.object({
      success: z.boolean(),
      shopsProcessed: z.number(),
      periodKey: z.string(),
    }),
  },
  async (input) => {
    console.log('[MetricsAggregator] Starting global platform aggregation...');
    const result = await runMetricsAggregation(adminDb, {
      periodKey: input?.periodKey,
    });
    return {
      success: result.success,
      shopsProcessed: result.shopsProcessed,
      periodKey: result.periodKey,
    };
  }
);

export async function runGlobalMetrics(input?: { periodKey?: string }) {
  return metricsAggregatorFlow(input);
}
