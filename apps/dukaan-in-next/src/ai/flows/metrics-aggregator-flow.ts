
'use server';

import { ai } from '@/ai/genkit';
import { z } from 'zod';
import { adminDb } from '@/lib/firebase-admin';
import { reconcileGlobalMetrics, type ReconcileMetricsResult } from '@/lib/metrics';

const DEFAULT_PAGE_SIZE = 500;

export { reconcileGlobalMetrics, type ReconcileMetricsResult };

/**
 * Platform-wide metrics aggregator.
 * Calculates MRR, shop counts, and conversion rates via cursor pagination.
 */
const metricsAggregatorFlow = ai.defineFlow(
  {
    name: 'metricsAggregatorFlow',
    inputSchema: z.void(),
    outputSchema: z.object({
      success: z.boolean(),
      shopsProcessed: z.number(),
      pagesScanned: z.number(),
      mrr: z.number(),
      activeSubscriptions: z.number(),
      activeTrials: z.number(),
      churnedShops: z.number(),
      trialToPaidConversionRate: z.number(),
    }),
  },
  async () => {
    console.log('[MetricsAggregator] Starting paginated global platform reconciliation...');
    return reconcileGlobalMetrics(adminDb, DEFAULT_PAGE_SIZE);
  }
);

export async function runGlobalMetrics() {
  return metricsAggregatorFlow();
}
