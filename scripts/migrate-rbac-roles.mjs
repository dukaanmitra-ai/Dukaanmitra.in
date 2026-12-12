#!/usr/bin/env node
/**
 * Deterministic RBAC Role Migration Script
 *
 * Migrates legacy role strings in:
 *   1. SQLite (`apps/ai-services/dukaanmitra.db`) `users` table
 *   2. Firestore (`users`, `admins`, `merchants`) when FIREBASE_SERVICE_ACCOUNT_KEY or ADC is available
 *
 * Usage:
 *   node scripts/migrate-rbac-roles.mjs [--dry-run] [--sqlite-path=apps/ai-services/dukaanmitra.db] [--firestore]
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

export const LEGACY_ROLE_MAP = Object.freeze({
  super_admin: 'super_admin',
  superadmin: 'super_admin',
  sales_rep: 'sales_rep',
  franchise_admin: 'sales_rep',
  delivery_lead: 'delivery_lead',
  finance: 'finance',
  client: 'client',
  owner: 'client',
  merchant: 'client',
  manager: 'client',
  staff: 'client',
  viewer: 'client',
});

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const runFirestore = args.includes('--firestore');
const sqliteArg = args.find((a) => a.startsWith('--sqlite-path='));
const sqlitePath = sqliteArg
  ? path.resolve(repoRoot, sqliteArg.split('=')[1])
  : path.resolve(repoRoot, 'apps/ai-services/dukaanmitra.db');

function migrateSqlite(dbPath) {
  if (!fs.existsSync(dbPath)) {
    console.log(`[SQLite] Database not found at ${dbPath}; skipping.`);
    return;
  }

  const pyScript = `
import sqlite3, sys
from pathlib import Path
sys.path.insert(0, str(Path(${JSON.stringify(path.resolve(repoRoot, 'apps/ai-services'))})))
import rbac

db_path = ${JSON.stringify(dbPath)}
dry_run = ${dryRun ? 'True' : 'False'}

conn = sqlite3.connect(db_path)
conn.row_factory = sqlite3.Row
row = conn.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='users'").fetchone()
if not row:
    print("[SQLite] No users table found; skipping.")
    sys.exit(0)

rows = conn.execute("SELECT id, business_id, display_name, role, created_at FROM users").fetchall()
updates = []
for r in rows:
    mapped = rbac.normalize_role(r["role"], allow_legacy=True)
    if not mapped:
        raise RuntimeError(f"Unmapped legacy SQLite role '{r['role']}' for user {r['id']}")
    updates.append((r["id"], r["business_id"], r["display_name"], mapped, r["created_at"]))

print(f"[SQLite] Found {len(updates)} user rows to migrate (dry_run={dry_run}).")
if not dry_run:
    conn.execute("PRAGMA foreign_keys=OFF")
    conn.execute("DROP TABLE IF EXISTS users_migrated")
    conn.execute("""
        CREATE TABLE users_migrated(
          id TEXT PRIMARY KEY,
          business_id TEXT NOT NULL,
          display_name TEXT NOT NULL,
          role TEXT NOT NULL CHECK(role IN ('super_admin','sales_rep','delivery_lead','finance','client')),
          created_at TEXT NOT NULL,
          FOREIGN KEY(business_id) REFERENCES businesses(id)
        )
    """)
    conn.executemany("INSERT INTO users_migrated VALUES(?,?,?,?,?)", updates)
    conn.execute("DROP TABLE users")
    conn.execute("ALTER TABLE users_migrated RENAME TO users")
    conn.commit()
    conn.execute("PRAGMA foreign_keys=ON")
    print("[SQLite] Migration complete.")
conn.close()
`;

  const output = execFileSync('python3', ['-c', pyScript], { encoding: 'utf8' });
  process.stdout.write(output);
}

async function migrateFirestore() {
  if (!runFirestore) {
    console.log('[Firestore] Skipped (pass --firestore to execute Firestore backfill).');
    return;
  }
  const { adminAuth, adminDb } = await import(
    path.resolve(repoRoot, 'apps/dukaan-in-next/src/lib/firebase-admin.ts')
  );

  // 1. Migrate /users collection
  const usersSnap = await adminDb.collection('users').get();
  let migratedCount = 0;
  for (const docSnap of usersSnap.docs) {
    const data = docSnap.data();
    const mappedRole = LEGACY_ROLE_MAP[String(data.role || '').toLowerCase()];
    if (!mappedRole) {
      console.warn(`[Firestore] Skipping unknown role '${data.role}' for uid=${docSnap.id}`);
      continue;
    }
    const status = ['active', 'pending', 'suspended'].includes(data.status)
      ? data.status
      : 'active';
    const claims = {
      role: mappedRole,
      status,
      ...(typeof data.shopId === 'string' && data.shopId ? { shopId: data.shopId } : {}),
    };
    if (!dryRun) {
      await docSnap.ref.update({ role: mappedRole, status });
      await adminAuth.setCustomUserClaims(docSnap.id, claims);
    }
    migratedCount += 1;
  }

  // 2. Backfill legacy /admins collection -> super_admin
  const adminsSnap = await adminDb.collection('admins').get();
  for (const docSnap of adminsSnap.docs) {
    if (!dryRun) {
      await adminDb.collection('users').doc(docSnap.id).set(
        { uid: docSnap.id, role: 'super_admin', status: 'active' },
        { merge: true }
      );
      await adminAuth.setCustomUserClaims(docSnap.id, { role: 'super_admin', status: 'active' });
    }
    migratedCount += 1;
  }

  // 3. Backfill legacy /merchants collection -> client with bound shopId
  const merchantsSnap = await adminDb.collection('merchants').get();
  for (const docSnap of merchantsSnap.docs) {
    const storeId = docSnap.data()?.storeId;
    const claims = {
      role: 'client',
      status: 'active',
      ...(typeof storeId === 'string' && storeId ? { shopId: storeId } : {}),
    };
    if (!dryRun) {
      await adminDb.collection('users').doc(docSnap.id).set(
        { uid: docSnap.id, role: 'client', status: 'active', ...(storeId ? { shopId: storeId } : {}) },
        { merge: true }
      );
      await adminAuth.setCustomUserClaims(docSnap.id, claims);
    }
    migratedCount += 1;
  }

  console.log(`[Firestore] Processed ${migratedCount} records (dry_run=${dryRun}).`);
}

migrateSqlite(sqlitePath);
await migrateFirestore();
