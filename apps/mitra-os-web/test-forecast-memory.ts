import assert from 'node:assert/strict';
import {
  computeVarianceAdjustedForecast,
  getTemporalForecast,
} from './services/geminiService';
import { getShopMemoryCollectionPaths } from './services/memoryService';

async function run() {
  // 1. Live temporal forecast computed from MRR snapshots & variance deltas (NOT static stub)
  const liveForecast = await getTemporalForecast([], {
    snapshots: [
      { periodKey: '2026-10', mrr: 25000, forecastedMrr: 25000, varianceAmount: 0, variancePct: 0 },
      { periodKey: '2026-11', mrr: 30000, forecastedMrr: 25000, varianceAmount: 5000, variancePct: 20 },
    ],
  });
  assert.notDeepEqual(liveForecast.predicted_revenue, [100, 200, 150, 300, 250, 400, 350]);
  assert.equal(liveForecast.snapshots_used, 2);
  assert.equal(liveForecast.predicted_revenue.length, 7);
  assert.ok(liveForecast.predicted_revenue[0] > 30000);
  assert.ok(liveForecast.variance_summary.includes('2 MRR snapshots'));

  // 2. Bounded to max 6 snapshots
  const manySnapshots = Array.from({ length: 10 }, (_, i) => ({
    periodKey: `2026-0${i + 1}`,
    mrr: 10000 + i * 1000,
    forecastedMrr: 10000 + i * 900,
    varianceAmount: i * 100,
    variancePct: 5,
  }));
  const boundedForecast = computeVarianceAdjustedForecast(manySnapshots);
  assert.equal(boundedForecast.snapshots_used, 6);

  // 3. Tenant-scoped graph memory paths under shops/{shopId}
  const paths = getShopMemoryCollectionPaths('shop_123');
  assert.equal(paths.nodesPath, 'shops/shop_123/memory_nodes');
  assert.equal(paths.relationsPath, 'shops/shop_123/memory_relations');

  console.log('✅ All mitra-os-web temporal forecast and graph memory path tests passed!');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
