import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  MemoryManager,
  FirestoreMemoryStorageAdapter,
} from './src/ai/memoryManager';
import {
  AgentWorker,
  buildActionFingerprint,
} from './src/ai/agentWorker';
import { AgentSupervisor } from './src/ai/supervisor';
import { toolRegistry } from './src/ai/toolRegistry';
import {
  formatDynamicCorrectionExamples,
  loadRecentKhataCorrections,
  MAX_KHATA_CORRECTION_EXAMPLES,
} from './src/ai/flows/transaction-parser-flow';
import { runMetricsAggregation } from './src/ai/flows/metrics-aggregator-flow';
import { loadRecentUserAiHistory } from './src/ai/flows/orchestrator-flow';

/** Minimal in-memory Firestore mock supporting nested collections, doc.set, orderBy, limit, where, get */
function createMockAdminDb() {
  const collections = new Map<string, Map<string, Record<string, any>>>();

  function getColMap(colPath: string): Map<string, Record<string, any>> {
    if (!collections.has(colPath)) {
      collections.set(colPath, new Map());
    }
    return collections.get(colPath)!;
  }

  function makeCollectionRef(colPath: string, filters: Array<(d: any) => boolean> = [], orderField?: string, orderDir?: string, limitCount?: number): any {
    return {
      doc: (docId?: string) => {
        const id = docId ?? `auto_${Math.random().toString(36).slice(2, 8)}`;
        return {
          id,
          set: async (data: Record<string, any>, opts?: { merge?: boolean }) => {
            const col = getColMap(colPath);
            const prev = opts?.merge ? col.get(id) ?? {} : {};
            col.set(id, { ...prev, ...data });
          },
          get: async () => {
            const val = getColMap(colPath).get(id);
            return { id, exists: Boolean(val), data: () => val };
          },
          delete: async () => {
            getColMap(colPath).delete(id);
          },
          collection: (sub: string) => makeCollectionRef(`${colPath}/${id}/${sub}`),
        };
      },
      where: (field: string, op: string, value: any) =>
        makeCollectionRef(
          colPath,
          [...filters, (d) => (op === '==' ? d[field] === value : true)],
          orderField,
          orderDir,
          limitCount
        ),
      orderBy: (field: string, dir = 'asc') =>
        makeCollectionRef(colPath, filters, field, dir, limitCount),
      limit: (n: number) =>
        makeCollectionRef(colPath, filters, orderField, orderDir, n),
      get: async () => {
        let entries = Array.from(getColMap(colPath).entries()).map(([id, data]) => ({
          id,
          data: () => ({ ...data }),
          ref: { delete: async () => getColMap(colPath).delete(id) },
        }));
        for (const fn of filters) {
          entries = entries.filter((e) => fn(e.data()));
        }
        if (orderField) {
          entries.sort((a, b) => {
            const av = a.data()[orderField] ?? 0;
            const bv = b.data()[orderField] ?? 0;
            return orderDir === 'desc' ? (bv > av ? 1 : bv < av ? -1 : 0) : av > bv ? 1 : av < bv ? -1 : 0;
          });
        }
        if (typeof limitCount === 'number') {
          entries = entries.slice(0, limitCount);
        }
        return {
          size: entries.length,
          docs: entries,
          forEach: (cb: (doc: any) => void) => entries.forEach(cb),
        };
      },
    };
  }

  return {
    db: { collection: (name: string) => makeCollectionRef(name) },
    collections,
  };
}

async function runTests() {
  // 1. Server-side MemoryManager works in Node without window.sessionStorage
  assert.equal(typeof (globalThis as any).window, 'undefined');
  const { db, collections } = createMockAdminDb();

  const adapter = new FirestoreMemoryStorageAdapter(db);
  const memShopA = new MemoryManager({ shopId: 'shop_a', userId: 'user_a', adapter });
  await memShopA.appendEpisodic('Merchant corrected Dudh -> Amul Gold Milk 500ml');
  assert.ok(memShopA.getEpisodic().includes('Amul Gold Milk'));
  assert.equal(collections.get('shops/shop_a/ai_memory')?.size, 1);
  assert.equal(collections.get('users/user_a/ai_history')?.size, 1);

  // Fresh instance hydrates tenant-scoped memory without cross-tenant leakage
  const memShopAFresh = new MemoryManager({ shopId: 'shop_a', adapter });
  const loadedA = await memShopAFresh.loadEpisodic();
  assert.ok(loadedA.includes('Amul Gold Milk'));

  const memShopB = new MemoryManager({ shopId: 'shop_b', adapter });
  const loadedB = await memShopB.loadEpisodic();
  assert.equal(loadedB, '');

  // 2. AgentWorker + AgentSupervisor episodic context + cycle-detection + recursion cap
  toolRegistry.register({
    name: 'mockLedgerTool',
    description: 'Mock ledger tool',
    inputSchema: {},
    exampleInput: {},
    exampleOutput: {},
    handler: async (params: any) => ({ ok: true, params }),
  });

  // 2a. Previously rejected proposal fingerprint halts immediately
  const rejectedFp = buildActionFingerprint('mockLedgerTool', { customer: 'Ramesh', amount: 500 });
  const workerRejected = new AgentWorker({
    shopId: 'shop_a',
    memory: memShopAFresh,
    rejectedFingerprints: [rejectedFp],
    llmInvoker: async (_ctx, mode) => {
      if (mode === 'thought') return { data: { reasoning: 'Create ledger entry', plan: ['call tool'] }, cost: 0.0001 };
      return { data: { toolName: 'mockLedgerTool', parameters: { amount: 500, customer: 'Ramesh' } }, cost: 0.0001 };
    },
  });
  const rejectedOut = await workerRejected.run('Ramesh 500 udhaar');
  assert.ok(rejectedOut.includes('Circuit breaker halted'));
  assert.ok(rejectedOut.includes('previously rejected'));

  // 2b. Duplicate action loop halts via cycle breaker
  const workerDup = new AgentWorker({
    shopId: 'shop_a',
    maxIterations: 5,
    llmInvoker: async (_ctx, mode) => {
      if (mode === 'thought') return { data: { reasoning: 'Keep calling', plan: ['step'] }, cost: 0.0001 };
      return { data: { toolName: 'mockLedgerTool', parameters: { amount: 100 } }, cost: 0.0001 };
    },
  });
  const dupOut = await workerDup.run('Loop test');
  assert.ok(dupOut.includes('Circuit breaker halted'));
  assert.ok(dupOut.includes('repeated identical action'));

  // 2c. Recursion depth cap stops when distinct actions exceed maxIterations
  let stepCounter = 0;
  const workerCap = new AgentWorker({
    shopId: 'shop_a',
    maxIterations: 2,
    llmInvoker: async (_ctx, mode) => {
      if (mode === 'thought') return { data: { reasoning: 'Next step', plan: ['step'] }, cost: 0.0001 };
      stepCounter++;
      return { data: { toolName: 'mockLedgerTool', parameters: { step: stepCounter } }, cost: 0.0001 };
    },
  });
  const capOut = await workerCap.run('Cap test');
  assert.ok(capOut.includes('Reached max iterations (2)'));

  // 2d. AgentSupervisor shares memory with worker and injects episodic context
  let seenContext: string[] = [];
  const supervisor = new AgentSupervisor({ shopId: 'shop_a', adapter });
  const supAns = await supervisor.handle('Check history', {
    llmInvoker: async (ctx) => {
      seenContext = ctx;
      return { data: { reasoning: 'Done using memory' }, cost: 0.0001 };
    },
  });
  assert.equal(supAns, 'Done using memory');
  assert.ok(seenContext.some((c) => c.includes('Amul Gold Milk')));

  // 3. Khata corrections loader & dynamic few-shot injection (bounded to 5, tenant-isolated)
  for (let i = 1; i <= 7; i++) {
    await db
      .collection('shops')
      .doc('shop_a')
      .collection('khata_corrections')
      .doc(`corr_${i}`)
      .set({
        shop_id: 'shop_a',
        raw_query: `chotu ${i * 10} chai`,
        corrected_parse: {
          customer_name: 'Chotu Sharma',
          amount: i * 10,
          items: 'Masala Chai',
          type: 'credit',
        },
        verified: true,
        createdAt: 1000 + i,
      });
  }
  const loadedCorr = await loadRecentKhataCorrections('shop_a', 10, db);
  assert.equal(loadedCorr.length, MAX_KHATA_CORRECTION_EXAMPLES);
  const formatted = formatDynamicCorrectionExamples(loadedCorr);
  assert.ok(formatted.includes('Chotu Sharma'));
  assert.ok(formatted.includes('Masala Chai'));
  const otherShopCorr = await loadRecentKhataCorrections('shop_b', 5, db);
  assert.equal(otherShopCorr.length, 0);

  // 4. Metrics aggregator creates distinct snapshots & computes variance without losing prior periods
  await db.collection('shops').doc('s1').set({ status: 'active', mrr: 10000 });
  await db.collection('shops').doc('s2').set({ status: 'active', mrr: 15000 });
  const run1 = await runMetricsAggregation(db, {
    periodKey: '2026-10',
    timestampFactory: () => 1_760_000_000_000,
  });
  assert.equal(run1.snapshot.mrr, 25000);

  await db.collection('shops').doc('s3').set({ status: 'active', mrr: 5000 });
  const run2 = await runMetricsAggregation(db, {
    periodKey: '2026-11',
    timestampFactory: () => 1_762_000_000_000,
  });
  assert.equal(run2.snapshot.mrr, 30000);
  assert.equal(run2.snapshot.varianceAmount, 5000);
  assert.equal(collections.get('metrics/global/mrr_snapshots')?.size, 2);

  // 5. orchestratorFlow history loader
  const userHist = await loadRecentUserAiHistory('user_a', db);
  assert.ok(userHist.includes('Amul Gold Milk'));

  // 6. firestore.rules verification
  const rulesText = fs.readFileSync(path.join(process.cwd(), 'firestore.rules'), 'utf-8');
  assert.ok(rulesText.includes('match /khata_corrections/{correctionId}'));
  assert.ok(rulesText.includes('match /ai_memory/{memoryId}'));
  assert.ok(rulesText.includes('match /memory_nodes/{nodeId}'));
  assert.ok(rulesText.includes('match /memory_relations/{relationId}'));
  assert.ok(rulesText.includes('match /ai_history/{historyId}'));
  assert.ok(rulesText.includes('allow update, delete: if false; // Ledger is immutable'));

  console.log('✅ All dukaan-in-next feedback loop, metrics, memory, cycle-breaker, and rules tests passed!');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
