
'use server';

import { ai } from '@/ai/genkit';
import { z } from 'zod';
import { adminDb } from '@/lib/firebase-admin';
import { AggregateField, FieldValue } from 'firebase-admin/firestore';

/**
 * Platform-wide metrics aggregator.
 * Calculates MRR, shop counts, and conversion rates using Firestore server-side
 * aggregation queries to avoid full collection scans and document count caps.
 */
const metricsAggregatorFlow = ai.defineFlow(
  {
    name: 'metricsAggregatorFlow',
    inputSchema: z.void(),
    outputSchema: z.object({
      success: z.boolean(),
      shopsProcessed: z.number(),
    }),
  },
  async () => {
    console.log('[MetricsAggregator] Starting global platform aggregation...');

    const shopsCollection = adminDb.collection('shops');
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

    const totalShops = totalSnap.data().count;
    const activeSubscriptions = activeSnap.data().count;
    const totalMrr = Number(activeSnap.data().mrr ?? 0);
    const activeTrials = trialSnap.data().count;
    const churnedShops = churnedSnap.data().count;

    const funnelTotal = activeSubscriptions + activeTrials + churnedShops;
    const conversionRate =
      activeSubscriptions + churnedShops > 0 && funnelTotal > 0
        ? (activeSubscriptions / funnelTotal) * 100
        : 0;

    const metricsDoc = adminDb.collection('metrics').doc('global');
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

    return { success: true, shopsProcessed: totalShops };
  }
);

export async function runGlobalMetrics() {
    return metricsAggregatorFlow();
}
