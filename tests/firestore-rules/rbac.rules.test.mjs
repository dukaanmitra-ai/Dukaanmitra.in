import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} from '@firebase/rules-unit-testing';
import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  Timestamp,
} from 'firebase/firestore';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const RULES_PATH = path.join(ROOT, 'firestore.rules');
const DUKAAN_RULES_PATH = path.join(ROOT, 'apps/dukaan-in-next/firestore.rules');
const MITRA_RULES_PATH = path.join(ROOT, 'apps/mitra-os-web/firestore.rules');

const PROJECT_ID = 'demo-dukaanmitra-rbac';

let testEnv;

function parseEmulatorHost() {
  const envHost = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
  const [host, portStr] = envHost.split(':');
  return { host: host || '127.0.0.1', port: Number(portStr || 8080) };
}

before(async () => {
  const rules = fs.readFileSync(RULES_PATH, 'utf8');
  const { host, port } = parseEmulatorHost();
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { host, port, rules },
  });
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

beforeEach(async () => {
  await testEnv.clearFirestore();
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    const nowSec = Math.floor(Date.now() / 1000);

    // Seed user profiles
    await setDoc(doc(db, 'users', 'uid_super'), {
      uid: 'uid_super',
      role: 'super_admin',
      status: 'active',
      shopId: 'shop_A',
      displayName: 'Platform Admin',
    });
    await setDoc(doc(db, 'users', 'uid_sales_a'), {
      uid: 'uid_sales_a',
      role: 'sales_rep',
      status: 'active',
      shopId: 'shop_A',
      displayName: 'Sales Rep A',
    });
    await setDoc(doc(db, 'users', 'uid_delivery_a'), {
      uid: 'uid_delivery_a',
      role: 'delivery_lead',
      status: 'active',
      shopId: 'shop_A',
      displayName: 'Delivery Lead A',
    });
    await setDoc(doc(db, 'users', 'uid_finance_a'), {
      uid: 'uid_finance_a',
      role: 'finance',
      status: 'active',
      shopId: 'shop_A',
      displayName: 'Finance Lead A',
    });
    await setDoc(doc(db, 'users', 'uid_client_a'), {
      uid: 'uid_client_a',
      role: 'client',
      status: 'active',
      shopId: 'shop_A',
      displayName: 'Merchant A',
    });
    await setDoc(doc(db, 'users', 'uid_suspended'), {
      uid: 'uid_suspended',
      role: 'client',
      status: 'suspended',
      shopId: 'shop_A',
    });
    await setDoc(doc(db, 'users', 'uid_revoked'), {
      uid: 'uid_revoked',
      role: 'client',
      status: 'active',
      shopId: 'shop_A',
      sessionRevokedAt: Timestamp.fromMillis((nowSec + 60) * 1000),
    });

    // Seed Shop A & Shop B data
    for (const shopId of ['shop_A', 'shop_B']) {
      await setDoc(doc(db, 'shops', shopId), {
        id: shopId,
        name: `Kirana ${shopId}`,
        owner_id: shopId === 'shop_A' ? 'uid_client_a' : 'uid_client_b',
        status: 'active',
      });
      await setDoc(doc(db, 'shops', shopId, 'customers', 'cust_1'), {
        shop_id: shopId,
        phone: '9876543210',
        name: 'Ramesh',
        totalUdhaar: 500,
        total_spent: 2500,
      });
      await setDoc(doc(db, 'shops', shopId, 'ledger', 'ledg_1'), {
        shop_id: shopId,
        amount: 500,
        type: 'credit',
      });
      await setDoc(doc(db, 'shops', shopId, 'orders', 'ord_1'), {
        shop_id: shopId,
        status: 'pending',
        total: 300,
      });
      await setDoc(doc(db, 'shops', shopId, 'finance', 'fin_1'), {
        shop_id: shopId,
        mrr: 999,
      });
    }

    // Seed audit log
    await setDoc(doc(db, 'auditLogs', 'audit_a'), {
      shopId: 'shop_A',
      action: 'ledger:create',
    });
  });
});

function ctxFor(uid, { role, shop_id = 'shop_A', status = 'active', email = `${uid}@dukaanmitra.in`, email_verified = true, auth_time = Math.floor(Date.now() / 1000) } = {}) {
  return testEnv.authenticatedContext(uid, {
    role,
    shop_id,
    status,
    email,
    email_verified,
    auth_time,
  });
}

test('01. Canonical firestore.rules parity across root, dukaan-in-next, and mitra-os-web (no hardcoded Gmail backdoor)', () => {
  const rootRules = fs.readFileSync(RULES_PATH, 'utf8');
  const dukaanRules = fs.readFileSync(DUKAAN_RULES_PATH, 'utf8');
  const mitraRules = fs.readFileSync(MITRA_RULES_PATH, 'utf8');
  assert.equal(dukaanRules, rootRules, 'apps/dukaan-in-next/firestore.rules must match canonical root firestore.rules');
  assert.equal(mitraRules, rootRules, 'apps/mitra-os-web/firestore.rules must match canonical root firestore.rules');
  assert.equal(rootRules.includes('AMITSHARMA99976@gmail.com'), false, 'Hardcoded personal Gmail admin backdoor must be removed');
});

test('02. Unauthenticated requests are denied across protected collections', async () => {
  const unauth = testEnv.unauthenticatedContext().firestore();
  await assertFails(getDoc(doc(unauth, 'shops', 'shop_A')));
  await assertFails(getDoc(doc(unauth, 'shops', 'shop_A', 'ledger', 'ledg_1')));
  await assertFails(getDoc(doc(unauth, 'users', 'uid_client_a')));
  await assertFails(setDoc(doc(unauth, 'memory_nodes', 'node_1'), { storeId: 'shop_A', entity: 'Test' }));
});

test('03. Hardcoded Gmail address without super_admin claim is denied admin access', async () => {
  const gmailCtx = ctxFor('uid_gmail_legacy', {
    role: 'client',
    shop_id: 'shop_A',
    email: 'AMITSHARMA99976@gmail.com',
  }).firestore();
  await assertFails(getDoc(doc(gmailCtx, 'shops', 'shop_B')));
  await assertFails(setDoc(doc(gmailCtx, 'admins', 'uid_gmail_legacy'), { role: 'super_admin' }));
});

test('04. Suspended accounts and revoked sessions are denied access', async () => {
  const suspendedDb = ctxFor('uid_suspended', { role: 'client', shop_id: 'shop_A', status: 'suspended' }).firestore();
  await assertFails(getDoc(doc(suspendedDb, 'shops', 'shop_A')));
  await assertFails(getDoc(doc(suspendedDb, 'shops', 'shop_A', 'ledger', 'ledg_1')));

  const revokedDb = ctxFor('uid_revoked', {
    role: 'client',
    shop_id: 'shop_A',
    status: 'active',
    auth_time: Math.floor(Date.now() / 1000) - 300,
  }).firestore();
  await assertFails(getDoc(doc(revokedDb, 'shops', 'shop_A')));
});

test('05. User cannot modify role, status, or shopId on /users/{userId}, but can update displayName', async () => {
  const clientDb = ctxFor('uid_client_a', { role: 'client', shop_id: 'shop_A' }).firestore();

  await assertFails(updateDoc(doc(clientDb, 'users', 'uid_client_a'), { role: 'super_admin' }));
  await assertFails(updateDoc(doc(clientDb, 'users', 'uid_client_a'), { status: 'suspended' }));
  await assertFails(updateDoc(doc(clientDb, 'users', 'uid_client_a'), { shopId: 'shop_B' }));
  await assertFails(setDoc(doc(clientDb, 'users', 'uid_new_self'), { role: 'client', status: 'active' }));

  await assertSucceeds(updateDoc(doc(clientDb, 'users', 'uid_client_a'), { displayName: 'Sharma Kirana Updated' }));
});

test('06. Cross-tenant isolation denies Shop A users from reading or writing Shop B data', async () => {
  for (const [uid, role] of [
    ['uid_client_a', 'client'],
    ['uid_sales_a', 'sales_rep'],
    ['uid_delivery_a', 'delivery_lead'],
    ['uid_finance_a', 'finance'],
  ]) {
    const db = ctxFor(uid, { role, shop_id: 'shop_A' }).firestore();
    await assertFails(getDoc(doc(db, 'shops', 'shop_B')));
    await assertFails(getDoc(doc(db, 'shops', 'shop_B', 'ledger', 'ledg_1')));
    await assertFails(getDoc(doc(db, 'shops', 'shop_B', 'orders', 'ord_1')));
    await assertFails(setDoc(doc(db, 'shops', 'shop_B', 'ledger', 'ledg_evil'), { shop_id: 'shop_B', amount: 100 }));
  }
});

test('07. super_admin has cross-tenant read/write and user management, but still cannot mutate immutable ledger', async () => {
  const saDb = ctxFor('uid_super', { role: 'super_admin', shop_id: 'shop_A' }).firestore();
  await assertSucceeds(getDoc(doc(saDb, 'shops', 'shop_B')));
  await assertSucceeds(getDoc(doc(saDb, 'shops', 'shop_B', 'finance', 'fin_1')));
  await assertSucceeds(updateDoc(doc(saDb, 'users', 'uid_client_a'), { role: 'finance' }));
  await assertFails(updateDoc(doc(saDb, 'shops', 'shop_A', 'ledger', 'ledg_1'), { amount: 9999 }));
  await assertFails(deleteDoc(doc(saDb, 'shops', 'shop_A', 'ledger', 'ledg_1')));
});

test('08. finance role can read/write own shop finance & ledger create, read shop auditLogs, but denied admin & cross-tenant', async () => {
  const finDb = ctxFor('uid_finance_a', { role: 'finance', shop_id: 'shop_A' }).firestore();
  await assertSucceeds(getDoc(doc(finDb, 'shops', 'shop_A', 'finance', 'fin_1')));
  await assertSucceeds(setDoc(doc(finDb, 'shops', 'shop_A', 'finance', 'fin_2'), { shop_id: 'shop_A', payout: 500 }));
  await assertSucceeds(setDoc(doc(finDb, 'shops', 'shop_A', 'ledger', 'ledg_fin'), { shop_id: 'shop_A', amount: 250, type: 'credit' }));
  await assertSucceeds(getDoc(doc(finDb, 'auditLogs', 'audit_a')));
  await assertFails(updateDoc(doc(finDb, 'shops', 'shop_A', 'ledger', 'ledg_1'), { amount: 1 }));
  await assertFails(deleteDoc(doc(finDb, 'shops', 'shop_A')));
});

test('09. sales_rep can manage own shop orders, customers, and ledger creates, but denied finance & shop delete', async () => {
  const salesDb = ctxFor('uid_sales_a', { role: 'sales_rep', shop_id: 'shop_A' }).firestore();
  await assertSucceeds(getDoc(doc(salesDb, 'shops', 'shop_A', 'orders', 'ord_1')));
  await assertSucceeds(setDoc(doc(salesDb, 'shops', 'shop_A', 'orders', 'ord_2'), { shop_id: 'shop_A', total: 120 }));
  await assertSucceeds(setDoc(doc(salesDb, 'shops', 'shop_A', 'ledger', 'ledg_sr'), { shop_id: 'shop_A', amount: 120, type: 'credit' }));
  await assertFails(getDoc(doc(salesDb, 'shops', 'shop_A', 'finance', 'fin_1')));
  await assertFails(setDoc(doc(salesDb, 'shops', 'shop_A', 'finance', 'fin_sr'), { shop_id: 'shop_A', mrr: 0 }));
  await assertFails(deleteDoc(doc(salesDb, 'shops', 'shop_A')));
});

test('10. delivery_lead can read & update own shop orders, but denied ledger and finance access', async () => {
  const delDb = ctxFor('uid_delivery_a', { role: 'delivery_lead', shop_id: 'shop_A' }).firestore();
  await assertSucceeds(getDoc(doc(delDb, 'shops', 'shop_A', 'orders', 'ord_1')));
  await assertSucceeds(updateDoc(doc(delDb, 'shops', 'shop_A', 'orders', 'ord_1'), { status: 'delivered' }));
  await assertFails(getDoc(doc(delDb, 'shops', 'shop_A', 'ledger', 'ledg_1')));
  await assertFails(setDoc(doc(delDb, 'shops', 'shop_A', 'ledger', 'ledg_dl'), { shop_id: 'shop_A', amount: 10 }));
  await assertFails(getDoc(doc(delDb, 'shops', 'shop_A', 'finance', 'fin_1')));
});

test('11. client can read own shop khata/ledger & create orders, but cannot mutate ledger or customer totalUdhaar', async () => {
  const clientDb = ctxFor('uid_client_a', { role: 'client', shop_id: 'shop_A' }).firestore();
  await assertSucceeds(getDoc(doc(clientDb, 'shops', 'shop_A', 'ledger', 'ledg_1')));
  await assertSucceeds(setDoc(doc(clientDb, 'shops', 'shop_A', 'orders', 'ord_client'), { shop_id: 'shop_A', total: 400 }));
  await assertSucceeds(updateDoc(doc(clientDb, 'shops', 'shop_A', 'customers', 'cust_1'), { name: 'Ramesh Ji' }));

  await assertFails(setDoc(doc(clientDb, 'shops', 'shop_A', 'ledger', 'ledg_client'), { shop_id: 'shop_A', amount: 10 }));
  await assertFails(updateDoc(doc(clientDb, 'shops', 'shop_A', 'customers', 'cust_1'), { totalUdhaar: 0 }));
  await assertFails(updateDoc(doc(clientDb, 'shops', 'shop_A', 'customers', 'cust_1'), { total_spent: 0 }));
  await assertFails(getDoc(doc(clientDb, 'shops', 'shop_A', 'finance', 'fin_1')));
});

test('12. memory_nodes and memory_relations require verified email and tenant ownership on create', async () => {
  const verifiedClientA = ctxFor('uid_client_a', { role: 'client', shop_id: 'shop_A', email_verified: true }).firestore();
  const unverifiedClientA = ctxFor('uid_client_a', { role: 'client', shop_id: 'shop_A', email_verified: false }).firestore();

  // Own tenant + verified email -> ALLOWED
  await assertSucceeds(setDoc(doc(verifiedClientA, 'memory_nodes', 'node_a'), { storeId: 'shop_A', entity: 'Milk' }));
  await assertSucceeds(setDoc(doc(verifiedClientA, 'memory_relations', 'rel_a'), { storeId: 'shop_A', relationship: 'bought' }));

  // Unverified email -> DENIED
  await assertFails(setDoc(doc(unverifiedClientA, 'memory_nodes', 'node_unv'), { storeId: 'shop_A', entity: 'Milk' }));
  await assertFails(setDoc(doc(unverifiedClientA, 'memory_relations', 'rel_unv'), { storeId: 'shop_A', relationship: 'bought' }));

  // Cross-tenant create -> DENIED
  await assertFails(setDoc(doc(verifiedClientA, 'memory_nodes', 'node_evil'), { storeId: 'shop_B', entity: 'Milk' }));
  await assertFails(setDoc(doc(verifiedClientA, 'memory_relations', 'rel_evil'), { storeId: 'shop_B', relationship: 'bought' }));
});
