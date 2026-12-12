import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc } from 'firebase/firestore';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '../../..');

const dukaanRulesPath = path.join(repoRoot, 'apps/dukaan-in-next/firestore.rules');
const mitraRulesPath = path.join(repoRoot, 'apps/mitra-os-web/firestore.rules');

const dukaanRules = fs.readFileSync(dukaanRulesPath, 'utf8');
const mitraRules = fs.readFileSync(mitraRulesPath, 'utf8');

// Static guardrail: no hardcoded personal emails in either rules file
assert(
  !dukaanRules.includes('AMITSHARMA99976@gmail.com'),
  'dukaan-in-next firestore.rules must not contain hardcoded personal emails'
);
assert(
  !mitraRules.includes('AMITSHARMA99976@gmail.com'),
  'mitra-os-web firestore.rules must not contain hardcoded personal emails'
);

const hostPort = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080').split(':');
const host = hostPort[0];
const port = Number(hostPort[1] || 8080);

async function testDukaanInNextRules() {
  console.log('🔥 Testing apps/dukaan-in-next/firestore.rules against Firestore Emulator...');
  const testEnv = await initializeTestEnvironment({
    projectId: 'dukaan-in-next-rbac-test',
    firestore: { host, port, rules: dukaanRules },
  });

  try {
    // Seed initial shop and user documents bypassing rules
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'shops', 'shop_1'), {
        id: 'shop_1',
        owner_id: 'client_u1',
        name: 'Sharma Kirana',
      });
      await setDoc(doc(db, 'shops', 'shop_2'), {
        id: 'shop_2',
        owner_id: 'client_u2',
        name: 'Verma Mart',
      });
      await setDoc(doc(db, 'auditLogs', 'audit_1'), {
        action: 'auth:role:downgrade',
      });
    });

    // Unauthenticated & unrecognized-role tokens are denied by default
    const anonDb = testEnv.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(anonDb, 'shops', 'shop_1')));

    const badRoleDb = testEnv
      .authenticatedContext('bad_u', { role: 'owner', shopId: 'shop_1' })
      .firestore();
    await assertFails(getDoc(doc(badRoleDb, 'shops', 'shop_1')));

    // super_admin: full read/write on shops, ledger, and auditLogs
    const superAdminDb = testEnv
      .authenticatedContext('sa_u', { role: 'super_admin' })
      .firestore();
    await assertSucceeds(getDoc(doc(superAdminDb, 'shops', 'shop_1')));
    await assertSucceeds(getDoc(doc(superAdminDb, 'auditLogs', 'audit_1')));
    await assertSucceeds(
      setDoc(doc(superAdminDb, 'shops', 'shop_1', 'ledger', 'led_sa'), {
        shop_id: 'shop_1',
        amount: 500,
      })
    );

    // finance: can read auditLogs & write ledger, cannot delete shop
    const financeDb = testEnv
      .authenticatedContext('fin_u', { role: 'finance' })
      .firestore();
    await assertSucceeds(getDoc(doc(financeDb, 'auditLogs', 'audit_1')));
    await assertSucceeds(
      setDoc(doc(financeDb, 'shops', 'shop_1', 'ledger', 'led_fin'), {
        shop_id: 'shop_1',
        amount: 200,
      })
    );

    // delivery_lead: can write inventory, DENIED direct ledger writes & auditLogs
    const deliveryDb = testEnv
      .authenticatedContext('del_u', { role: 'delivery_lead' })
      .firestore();
    await assertSucceeds(
      setDoc(doc(deliveryDb, 'shops', 'shop_1', 'inventory', 'sku_1'), { qty: 15 })
    );
    await assertFails(
      setDoc(doc(deliveryDb, 'shops', 'shop_1', 'ledger', 'led_del'), {
        shop_id: 'shop_1',
        amount: 100,
      })
    );
    await assertFails(getDoc(doc(deliveryDb, 'auditLogs', 'audit_1')));

    // sales_rep: can create/onboard a new shop, DENIED ledger writes
    const salesDb = testEnv
      .authenticatedContext('sales_u', { role: 'sales_rep' })
      .firestore();
    await assertSucceeds(
      setDoc(doc(salesDb, 'shops', 'shop_new'), {
        id: 'shop_new',
        owner_id: 'client_u3',
        name: 'New Kirana',
      })
    );
    await assertFails(
      setDoc(doc(salesDb, 'shops', 'shop_1', 'ledger', 'led_sales'), {
        shop_id: 'shop_1',
        amount: 100,
      })
    );

    // client: scoped strictly to own shopId
    const clientDb = testEnv
      .authenticatedContext('client_u1', { role: 'client', shopId: 'shop_1' })
      .firestore();
    await assertSucceeds(getDoc(doc(clientDb, 'shops', 'shop_1')));
    await assertSucceeds(
      setDoc(doc(clientDb, 'shops', 'shop_1', 'inventory', 'sku_2'), { qty: 8 })
    );
    await assertFails(getDoc(doc(clientDb, 'shops', 'shop_2')));
    await assertFails(
      setDoc(doc(clientDb, 'shops', 'shop_2', 'ledger', 'led_cross'), {
        shop_id: 'shop_2',
        amount: 999,
      })
    );

    console.log('  ✅ apps/dukaan-in-next/firestore.rules passed all five-tier checks');
  } finally {
    await testEnv.cleanup();
  }
}

async function testMitraOsWebRules() {
  console.log('🔥 Testing apps/mitra-os-web/firestore.rules against Firestore Emulator...');
  const testEnv = await initializeTestEnvironment({
    projectId: 'mitra-os-web-rbac-test',
    firestore: { host, port, rules: mitraRules },
  });

  try {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'stores', 'store_1'), {
        name: 'Gupta Store',
        ownerUid: 'client_u1',
        whatsappNumber: '+919999999999',
      });
      await setDoc(doc(db, 'stores', 'store_2'), {
        name: 'Other Store',
        ownerUid: 'client_u2',
        whatsappNumber: '+918888888888',
      });
    });

    // Previously hardcoded personal email WITHOUT super_admin claim must be DENIED
    const emailOnlyDb = testEnv
      .authenticatedContext('legacy_email_u', { email: 'AMITSHARMA99976@gmail.com' })
      .firestore();
    await assertFails(getDoc(doc(emailOnlyDb, 'stores', 'store_1')));
    await assertFails(setDoc(doc(emailOnlyDb, 'admins', 'legacy_email_u'), { role: 'super_admin' }));

    // super_admin claim succeeds on admins & stores
    const superAdminDb = testEnv
      .authenticatedContext('sa_u', { role: 'super_admin' })
      .firestore();
    await assertSucceeds(getDoc(doc(superAdminDb, 'stores', 'store_1')));
    await assertSucceeds(setDoc(doc(superAdminDb, 'admins', 'sa_u'), { role: 'super_admin' }));

    // finance: can create valid transactions
    const financeDb = testEnv
      .authenticatedContext('fin_u', { role: 'finance' })
      .firestore();
    await assertSucceeds(
      setDoc(doc(financeDb, 'stores', 'store_1', 'transactions', 'tx_1'), {
        type: 'sale',
        amount: 350,
      })
    );

    // delivery_lead: can write inventory, DENIED transaction writes
    const deliveryDb = testEnv
      .authenticatedContext('del_u', { role: 'delivery_lead' })
      .firestore();
    await assertSucceeds(
      setDoc(doc(deliveryDb, 'stores', 'store_1', 'inventory', 'item_1'), { qty: 20 })
    );
    await assertFails(
      setDoc(doc(deliveryDb, 'stores', 'store_1', 'transactions', 'tx_del'), {
        type: 'sale',
        amount: 100,
      })
    );

    // sales_rep: can create a store, DENIED transaction writes
    const salesDb = testEnv
      .authenticatedContext('sales_u', { role: 'sales_rep' })
      .firestore();
    await assertSucceeds(
      setDoc(doc(salesDb, 'stores', 'store_3'), {
        name: 'Onboarded Store',
        ownerUid: 'client_u3',
        whatsappNumber: '+917777777777',
      })
    );
    await assertFails(
      setDoc(doc(salesDb, 'stores', 'store_1', 'transactions', 'tx_sales'), {
        type: 'sale',
        amount: 100,
      })
    );

    // client: scoped to own storeId + ownerUid
    const clientDb = testEnv
      .authenticatedContext('client_u1', { role: 'client', shopId: 'store_1' })
      .firestore();
    await assertSucceeds(getDoc(doc(clientDb, 'stores', 'store_1')));
    await assertSucceeds(
      updateDoc(doc(clientDb, 'stores', 'store_1'), {
        name: 'Gupta General Store',
        ownerUid: 'client_u1',
        whatsappNumber: '+919999999999',
      })
    );
    await assertFails(getDoc(doc(clientDb, 'stores', 'store_2')));

    console.log('  ✅ apps/mitra-os-web/firestore.rules passed all five-tier checks');
  } finally {
    await testEnv.cleanup();
  }
}

await testDukaanInNextRules();
await testMitraOsWebRules();
console.log('✅ All Firestore Emulator five-tier RBAC rules tests PASSED!');
