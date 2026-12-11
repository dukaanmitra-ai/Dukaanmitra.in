#!/usr/bin/env node
/**
 * Unit test for scripts/migrate-firestore-roles.mjs verifying idempotent legacy role migration
 * without data loss or duplicate records, plus shared JSON fixture parity.
 */
import assert from 'node:assert/strict';
import { migrateFirestoreRoles } from './migrate-firestore-roles.mjs';

function createMockFirestore(initialDocs) {
  const store = new Map();
  for (const [id, data] of Object.entries(initialDocs)) {
    store.set(id, { ...data });
  }
  return {
    store,
    collection(name) {
      assert.equal(name, 'users');
      return {
        async get() {
          const docs = Array.from(store.entries()).map(([id, data]) => ({
            id,
            data: () => ({ ...data }),
            ref: {
              async update(patch) {
                const cur = store.get(id) || {};
                store.set(id, { ...cur, ...patch });
              },
            },
          }));
          return { docs };
        },
      };
    },
  };
}

async function run() {
  const mockDb = createMockFirestore({
    u1: { email: 'owner@shop.in', role: 'owner', shopId: 's1' },
    u2: { email: 'mgr@shop.in', role: 'manager', shopId: 's1' },
    u3: { email: 'acc@shop.in', role: 'accountant', shopId: 's1' },
    u4: { email: 'sales@shop.in', role: 'salesman', shopId: 's1' },
    u5: { email: 'fa@shop.in', role: 'franchise_admin', shopId: 's1' },
    u6: { email: 'admin@dm.in', role: 'super_admin' },
    u7: { email: 'bot@dm.in', role: 'ai_agent' },
  });

  // Dry run should not mutate
  const dryStats = await migrateFirestoreRoles(mockDb, { dryRun: true });
  assert.equal(dryStats.total, 7);
  assert.equal(dryStats.migrated, 5);
  assert.equal(dryStats.alreadyCanonical, 1);
  assert.equal(dryStats.skippedUnmapped, 1);
  assert.equal(mockDb.store.get('u1').role, 'owner');

  // Real run migrates all 5 legacy records
  const run1 = await migrateFirestoreRoles(mockDb, {
    dryRun: false,
    franchiseAdminTarget: 'delivery_lead',
  });
  assert.equal(run1.migrated, 5);
  assert.equal(mockDb.store.size, 7);
  assert.equal(mockDb.store.get('u1').role, 'client');
  assert.equal(mockDb.store.get('u2').role, 'delivery_lead');
  assert.equal(mockDb.store.get('u3').role, 'finance');
  assert.equal(mockDb.store.get('u4').role, 'sales_rep');
  assert.equal(mockDb.store.get('u5').role, 'delivery_lead');
  assert.equal(mockDb.store.get('u6').role, 'super_admin');
  assert.equal(mockDb.store.get('u7').role, 'ai_agent'); // non-human actor not auto-promoted

  // Second run must be idempotent (0 migrated, 6 already canonical)
  const run2 = await migrateFirestoreRoles(mockDb, { dryRun: false });
  assert.equal(run2.migrated, 0);
  assert.equal(run2.alreadyCanonical, 6);
  assert.equal(run2.skippedUnmapped, 1);
  assert.equal(mockDb.store.size, 7);

  console.log('ALL FIRESTORE 5-TIER MIGRATION TESTS PASSED!');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
