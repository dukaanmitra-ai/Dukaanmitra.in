#!/usr/bin/env node
/**
 * Idempotent Firestore `users` collection role migration script.
 * Converts legacy 4-role and 12-role user documents to the canonical 5-tier RBAC roles:
 *   super_admin | sales_rep | delivery_lead | finance | client
 *
 * Usage:
 *   node scripts/migrate-firestore-roles.mjs [--dry-run] [--franchise-admin-target=delivery_lead|super_admin]
 */

import { createRequire } from 'module';
import path from 'path';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rbac = require(path.resolve(__dirname, '../packages/rbac/index.js'));

/**
 * Migrates all user documents in a Firestore-like `db` instance.
 * Exported so unit tests can run it against an in-memory mock Firestore.
 */
export async function migrateFirestoreRoles(
  db,
  { dryRun = false, franchiseAdminTarget = 'delivery_lead' } = {},
) {
  if (franchiseAdminTarget !== 'delivery_lead' && franchiseAdminTarget !== 'super_admin') {
    throw new Error("franchiseAdminTarget must be 'delivery_lead' or 'super_admin'");
  }

  const usersSnap = await db.collection('users').get();
  const stats = {
    total: 0,
    alreadyCanonical: 0,
    migrated: 0,
    skippedUnmapped: 0,
    dryRun,
    changes: [],
    unmapped: [],
  };

  for (const doc of usersSnap.docs) {
    stats.total += 1;
    const data = doc.data() || {};
    const currentRole = data.role;

    if (rbac.isCanonicalRole(currentRole)) {
      stats.alreadyCanonical += 1;
      continue;
    }

    const mappedRole = rbac.mapLegacyRole(currentRole, { franchiseAdminTarget });
    if (!mappedRole) {
      stats.skippedUnmapped += 1;
      stats.unmapped.push({ uid: doc.id, role: currentRole ?? null });
      continue;
    }

    stats.changes.push({ uid: doc.id, from: currentRole, to: mappedRole });
    if (!dryRun) {
      await doc.ref.update({
        role: mappedRole,
        legacyRole: currentRole,
        rbacContractVersion: rbac.RBAC_CONTRACT_VERSION,
        rbacMigratedAt: new Date().toISOString(),
      });
    }
    stats.migrated += 1;
  }

  return stats;
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const faArg = args.find((a) => a.startsWith('--franchise-admin-target='));
  const franchiseAdminTarget = faArg ? faArg.split('=')[1] : 'delivery_lead';

  const { initializeApp, applicationDefault, getApps } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');

  if (getApps().length === 0) {
    initializeApp({ credential: applicationDefault() });
  }
  const db = getFirestore();
  const stats = await migrateFirestoreRoles(db, { dryRun, franchiseAdminTarget });
  console.log(JSON.stringify(stats, null, 2));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error('[migrate-firestore-roles] Failed:', err);
    process.exit(1);
  });
}
