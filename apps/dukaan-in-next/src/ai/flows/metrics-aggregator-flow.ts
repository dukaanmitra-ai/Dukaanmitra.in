
'use server';

import { ai } from '@/ai/genkit';
import { z } from 'zod';
import { adminDb } from '@/lib/firebase-admin';
import { FieldValue } from 'firebase-admin/firestore';
import { aggregateGlobalMetrics, type FirestoreDbLike } from './metrics-aggregator-core';
import { reconcileGlobalMetrics, type ReconcileMetricsResult } from '@/lib/metrics';

export { reconcileGlobalMetrics, type ReconcileMetricsResult };

/**
 * Platform-wide metrics aggregator.
 * Paginates through all shops via cursor pagination (`startAfter`), filters for
 * verified active subscriptions, writes append-only daily snapshots under
 * `metrics/daily/snapshots/{YYYY-MM-DD}`, and updates `metrics/global` with
 * computed deltas, trends, and deterministic 30-day MRR forecasts.
 */
const metricsAggregatorFlow = ai.defineFlow(
  {
    name: 'metricsAggregatorFlow',
    inputSchema: z.void(),
    outputSchema: z.object({
      success: z.boolean(),
      shopsProcessed: z.number(),
      pagesProcessed: z.number(),
      snapshotDate: z.string(),
      dailySnapshotCreated: z.boolean(),
    }),
  },
  async () => {
    console.log('[MetricsAggregator] Starting paginated global platform aggregation...');

    const result = await aggregateGlobalMetrics(adminDb as unknown as FirestoreDbLike, {
      pageSize: 500,
      serverTimestamp: () => FieldValue.serverTimestamp(),
    });

    console.log(
      `[MetricsAggregator] Processed ${result.shopsProcessed} shops across ${result.pagesProcessed} page(s) for ${result.snapshotDate}.`
    );

    return {
      success: result.success,
      shopsProcessed: result.shopsProcessed,
      pagesProcessed: result.pagesProcessed,
      snapshotDate: result.snapshotDate,
      dailySnapshotCreated: result.dailySnapshotCreated,
    };
  }
);

export async function runGlobalMetrics() {
  return metricsAggregatorFlow();
}
