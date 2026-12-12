#!/usr/bin/env node
/**
 * One-time idempotent backfill script to migrate legacy Firestore `users/{uid}`
 * roles (owner, staff, merchant, franchise_admin, manager, superadmin) to the
 * canonical 5-tier RBAC contract and synchronize Firebase Auth custom claims.
 *
 * Usage:
 *   node scripts/migrate-legacy-roles.js --dry-run
 *   FIREBASE_SERVICE_ACCOUNT_KEY='...' node scripts/migrate-legacy-roles.js
 */

'use strict';

const {
  isValidRole,
  normalizeRole,
  USER_STATUSES,
} = require('../packages/rbac-contract/lib/index.js');

function buildMigratedUserRecord(uid, data) {
  const rawRole = data?.role;
  const canonicalRole = normalizeRole(rawRole);
  if (!canonicalRole || !isValidRole(canonicalRole)) {
    return {
      uid,
      skipped: true,
      reason: `Unmapped role '${String(rawRole)}'`,
    };
  }

  const rawStatus = data?.status;
  const status = USER_STATUSES.includes(rawStatus) ? rawStatus : 'active';
  const shopId =
    typeof data?.shopId === 'string' && data.shopId.trim()
      ? data.shopId.trim()
      : typeof data?.shop_id === 'string' && data.shop_id.trim()
      ? data.shop_id.trim()
      : null;

  return {
    uid,
    skipped: false,
    changed: rawRole !== canonicalRole || rawStatus !== status,
    before: { role: rawRole, status: rawStatus, shopId: data?.shopId ?? null },
    after: { role: canonicalRole, status, shop_id: shopId },
  };
}

async function runMigration({ dryRun = true } = {}) {
  const adminApp = require('firebase-admin/app');
  const adminAuth = require('firebase-admin/auth');
  const adminFirestore = require('firebase-admin/firestore');

  if (!adminApp.getApps().length) {
    if (process.env.FIREBASE_SERVICE_ACCOUNT_KEY) {
      adminApp.initializeApp({
        credential: adminApp.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_KEY)),
      });
    } else {
      adminApp.initializeApp({ credential: adminApp.applicationDefault() });
    }
  }

  const db = adminFirestore.getFirestore();
  const auth = adminAuth.getAuth();
  const snap = await db.collection('users').get();

  let migrated = 0;
  let skipped = 0;

  for (const doc of snap.docs) {
    const plan = buildMigratedUserRecord(doc.id, doc.data());
    if (plan.skipped) {
      skipped += 1;
      console.warn(`[SKIP] uid=${doc.id}: ${plan.reason}`);
      continue;
    }

    if (dryRun) {
      console.log(`[DRY-RUN] uid=${doc.id}`, JSON.stringify(plan));
      migrated += 1;
      continue;
    }

    await db.collection('users').doc(doc.id).set(
      {
        role: plan.after.role,
        status: plan.after.status,
        shopId: plan.after.shop_id,
        migrated_at: adminFirestore.FieldValue.serverTimestamp(),
      },
      { merge: true }
    );

    await auth.setCustomUserClaims(doc.id, {
      role: plan.after.role,
      status: plan.after.status,
      shop_id: plan.after.shop_id,
    });

    if (plan.after.status === 'suspended' || plan.after.status === 'revoked') {
      await auth.revokeRefreshTokens(doc.id);
    }

    migrated += 1;
    console.log(`[MIGRATED] uid=${doc.id} -> role=${plan.after.role} shop_id=${plan.after.shop_id} status=${plan.after.status}`);
  }

  console.log(`Migration complete (dryRun=${dryRun}): migrated=${migrated}, skipped=${skipped}`);
}

if (require.main === module) {
  const dryRun = process.argv.includes('--dry-run');
  runMigration({ dryRun }).catch((err) => {
    console.error('Migration failed:', err);
    process.exit(1);
  });
}

module.exports = { buildMigratedUserRecord, runMigration };
