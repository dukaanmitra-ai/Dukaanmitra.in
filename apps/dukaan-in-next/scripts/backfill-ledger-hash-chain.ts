/**
 * One-time backfill script to compute deterministic SHA-256 genesis and chained
 * hashes for legacy ledger entries before enabling strict compromised alerts.
 *
 * Usage:
 *   npx tsx scripts/backfill-ledger-hash-chain.ts --dry-run
 *   npx tsx scripts/backfill-ledger-hash-chain.ts --shopId=SHOP_123
 *   npx tsx scripts/backfill-ledger-hash-chain.ts
 */

import { FieldValue } from 'firebase-admin/firestore';
import { adminDb } from '../src/lib/firebase-admin';
import {
  GENESIS_HASH,
  HASH_ALGORITHM,
  computeEntryHash,
  verifyLedgerChain,
  type ChainableLedgerEntry,
} from '../src/lib/modules/ledger/hash-chain';
import { normalizePhoneNumber } from '../src/lib/modules/ledger/phone';

interface BackfillOptions {
  dryRun: boolean;
  shopId?: string;
}

function parseArgs(argv: string[]): BackfillOptions {
  const dryRun = argv.includes('--dry-run');
  const shopArg = argv.find((arg) => arg.startsWith('--shopId='));
  const shopId = shopArg ? shopArg.split('=')[1]?.trim() : undefined;
  return { dryRun, shopId };
}

function toIsoDate(value: unknown, fallback: string): string {
  if (!value) return fallback;
  if (typeof value === 'string') return value;
  if (
    typeof value === 'object' &&
    value !== null &&
    'toDate' in value &&
    typeof (value as { toDate: () => Date }).toDate === 'function'
  ) {
    return (value as { toDate: () => Date }).toDate().toISOString();
  }
  if (value instanceof Date) return value.toISOString();
  return fallback;
}

async function backfillShop(shopId: string, dryRun: boolean) {
  const shopRef = adminDb.collection('shops').doc(shopId);
  const ledgerSnapshot = await shopRef.collection('ledger').get();

  if (ledgerSnapshot.empty) {
    console.log(`[Backfill] Shop ${shopId}: 0 entries (uninitialized)`);
    if (!dryRun) {
      await shopRef.update({
        ledgerEntryCount: 0,
        integrityStatus: 'uninitialized',
      });
    }
    return;
  }

  // Order deterministically by createdAt asc, then document id asc
  const docs = [...ledgerSnapshot.docs].sort((a, b) => {
    const aTime = toIsoDate(a.data().createdAt || a.data().recordedAt, '1970-01-01T00:00:00.000Z');
    const bTime = toIsoDate(b.data().createdAt || b.data().recordedAt, '1970-01-01T00:00:00.000Z');
    if (aTime !== bTime) return aTime.localeCompare(bTime);
    return a.id.localeCompare(b.id);
  });

  // Skip shops whose existing chain is already completely healthy
  const existingEntries: ChainableLedgerEntry[] = docs.map((d) => ({
    id: d.data().id || d.id,
    shop_id: d.data().shop_id || shopId,
    customerPhone: d.data().customerPhone,
    amount: d.data().amount,
    type: d.data().type,
    item: d.data().item,
    source: d.data().source,
    correlationId: d.data().correlationId,
    sequenceNumber: d.data().sequenceNumber,
    previousHash: d.data().previousHash,
    entryHash: d.data().entryHash,
    recordedAt: d.data().recordedAt,
  }));

  const shopDoc = await shopRef.get();
  const currentCheck = verifyLedgerChain(existingEntries, shopDoc.data()?.ledgerRootHash || null);
  if (currentCheck.status === 'healthy') {
    console.log(`[Backfill] Shop ${shopId}: already healthy (${currentCheck.entryCount} entries)`);
    return;
  }

  let previousHash = GENESIS_HASH;
  const batch = adminDb.batch();
  let updatedCount = 0;

  for (let index = 0; index < docs.length; index++) {
    const docSnap = docs[index];
    const data = docSnap.data();
    const sequenceNumber = index + 1;
    const entryId = data.id || docSnap.id;
    const correlationId = data.correlationId || `legacy-${shopId}-${entryId}`;
    const recordedAt = toIsoDate(
      data.recordedAt || data.createdAt,
      new Date(0).toISOString()
    );
    const amount = Number(Number(data.amount || 0).toFixed(2));
    const type: 'credit' | 'payment' = data.type === 'payment' ? 'payment' : 'credit';
    const item = (data.item || 'Saman').trim() || 'Saman';
    const source = data.source || 'app';

    let customerPhone = String(data.customerPhone || '');
    try {
      customerPhone = normalizePhoneNumber(customerPhone);
    } catch {
      // Preserve legacy identifier if non-standard so backfill still succeeds
    }

    const entryHash = computeEntryHash({
      sequenceNumber,
      previousHash,
      shopId,
      entryId,
      customerPhone,
      amount,
      type,
      item,
      source,
      correlationId,
      recordedAt,
    });

    if (!dryRun) {
      batch.update(docSnap.ref, {
        id: entryId,
        shop_id: shopId,
        customerPhone,
        amount,
        item,
        type,
        source,
        correlationId,
        sequenceNumber,
        previousHash,
        entryHash,
        hashAlgorithm: HASH_ALGORITHM,
        recordedAt,
      });
    }

    previousHash = entryHash;
    updatedCount++;
  }

  if (!dryRun) {
    batch.update(shopRef, {
      ledgerRootHash: previousHash,
      ledgerEntryCount: updatedCount,
      integrityStatus: 'healthy',
      lastVerifiedAt: FieldValue.serverTimestamp(),
    });
    await batch.commit();
  }

  console.log(
    `[Backfill] Shop ${shopId}: ${dryRun ? 'would backfill' : 'backfilled'} ${updatedCount} entries (rootHash=${previousHash})`
  );
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  console.log(
    `[Backfill] Starting ledger hash-chain backfill (dryRun=${options.dryRun}, shopId=${options.shopId || 'ALL'})`
  );

  if (options.shopId) {
    await backfillShop(options.shopId, options.dryRun);
    return;
  }

  const shopsSnapshot = await adminDb.collection('shops').get();
  for (const shopDoc of shopsSnapshot.docs) {
    await backfillShop(shopDoc.id, options.dryRun);
  }
  console.log(`[Backfill] Completed processing ${shopsSnapshot.size} shops.`);
}

main().catch((err) => {
  console.error('[Backfill] Fatal error:', err);
  process.exit(1);
});
