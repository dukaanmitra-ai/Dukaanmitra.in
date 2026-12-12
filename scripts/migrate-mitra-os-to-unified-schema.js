#!/usr/bin/env node
/**
 * Idempotent Firestore Schema Migration:
 * Migrates legacy `mitra-os-web` collections (`merchants`, `stores`,
 * `stores/{id}/customers`, `stores/{id}/transactions`) into the unified
 * Next.js schema (`users`, `shops`, `shops/{id}/customers`, `shops/{id}/ledger`).
 *
 * Usage:
 *   node scripts/migrate-mitra-os-to-unified-schema.js --dry-run
 *   node scripts/migrate-mitra-os-to-unified-schema.js
 */

function mapMerchantToUser(uid, merchantData = {}) {
  return {
    uid,
    email: merchantData.email || "",
    displayName: merchantData.displayName || merchantData.name || "",
    shopId: merchantData.storeId || merchantData.shopId || null,
    role: "owner",
    status: "active",
    migratedFrom: "mitra-os-web/merchants",
    createdAt: merchantData.createdAt || new Date(),
  };
}

function mapStoreToShop(storeId, storeData = {}) {
  return {
    id: storeId,
    owner_id: storeData.ownerUid || storeData.owner_id || "",
    name: storeData.name || "Migrated Store",
    phone: storeData.whatsappNumber || storeData.phone || "",
    whatsapp: storeData.whatsappNumber || storeData.whatsapp || "",
    plan: storeData.plan || "free",
    status: storeData.status || "trial",
    created_at: storeData.createdAt || storeData.created_at || new Date(),
    updated_at: new Date(),
    migratedFrom: "mitra-os-web/stores",
  };
}

function mapStoreCustomerToShopCustomer(shopId, customerId, customerData = {}) {
  return {
    id: customerId,
    shop_id: shopId,
    name: customerData.name || "Customer",
    phone: customerData.phone || customerData.whatsappNumber || customerId,
    totalUdhaar: Number(customerData.balance ?? customerData.totalUdhaar ?? 0),
    total_spent: Number(customerData.totalLTV ?? customerData.total_spent ?? 0),
    last_visit: customerData.lastTransactionAt || customerData.last_visit || new Date(),
    status: "REPEAT",
    created_at: customerData.createdAt || new Date(),
    updated_at: new Date(),
  };
}

function mapStoreTransactionToLedgerEntry(shopId, txId, txData = {}) {
  const normalizedType = txData.type === "udhaar" ? "credit" : "payment";
  return {
    id: txId,
    shop_id: shopId,
    customerPhone: txData.customerPhone || txData.customerId || "walk-in",
    customerName: txData.customerName || undefined,
    amount: Number(txData.amount || 0),
    item: txData.items || txData.description || "",
    type: normalizedType,
    source: "manual",
    createdAt: txData.timestamp ? new Date(txData.timestamp) : new Date(),
    migratedFrom: "mitra-os-web/transactions",
  };
}

async function runMigration({ dryRun = true } = {}) {
  const admin = require("firebase-admin");
  if (!admin.apps.length) {
    admin.initializeApp();
  }
  const db = admin.firestore();

  const summary = {
    merchantsScanned: 0,
    usersWritten: 0,
    storesScanned: 0,
    shopsWritten: 0,
    customersWritten: 0,
    ledgerEntriesWritten: 0,
  };

  // 1. Migrate merchants -> users
  const merchantsSnap = await db.collection("merchants").get();
  for (const merchantDoc of merchantsSnap.docs) {
    summary.merchantsScanned += 1;
    const userPayload = mapMerchantToUser(merchantDoc.id, merchantDoc.data());
    if (!dryRun) {
      await db.collection("users").doc(merchantDoc.id).set(userPayload, { merge: true });
    }
    summary.usersWritten += 1;
  }

  // 2. Migrate stores -> shops (+ customers & transactions -> ledger)
  const storesSnap = await db.collection("stores").get();
  for (const storeDoc of storesSnap.docs) {
    summary.storesScanned += 1;
    const shopId = storeDoc.id;
    const shopPayload = mapStoreToShop(shopId, storeDoc.data());
    if (!dryRun) {
      await db.collection("shops").doc(shopId).set(shopPayload, { merge: true });
    }
    summary.shopsWritten += 1;

    const customersSnap = await storeDoc.ref.collection("customers").get();
    for (const custDoc of customersSnap.docs) {
      const custPayload = mapStoreCustomerToShopCustomer(shopId, custDoc.id, custDoc.data());
      if (!dryRun) {
        await db
          .collection("shops")
          .doc(shopId)
          .collection("customers")
          .doc(custDoc.id)
          .set(custPayload, { merge: true });
      }
      summary.customersWritten += 1;
    }

    const txSnap = await storeDoc.ref.collection("transactions").get();
    for (const txDoc of txSnap.docs) {
      const ledgerPayload = mapStoreTransactionToLedgerEntry(shopId, txDoc.id, txDoc.data());
      if (!dryRun) {
        const ledgerRef = db.collection("shops").doc(shopId).collection("ledger").doc(txDoc.id);
        const existing = await ledgerRef.get();
        if (!existing.exists) {
          await ledgerRef.set(ledgerPayload);
        }
      }
      summary.ledgerEntriesWritten += 1;
    }
  }

  console.log(
    `[migrate-mitra-os] ${dryRun ? "DRY RUN" : "APPLIED"} complete:`,
    JSON.stringify(summary, null, 2)
  );
  return summary;
}

if (require.main === module) {
  const dryRun = process.argv.includes("--dry-run");
  runMigration({ dryRun }).catch((err) => {
    console.error("[migrate-mitra-os] Migration failed:", err);
    process.exit(1);
  });
}

module.exports = {
  mapMerchantToUser,
  mapStoreToShop,
  mapStoreCustomerToShopCustomer,
  mapStoreTransactionToLedgerEntry,
  runMigration,
};
