import assert from 'assert';
import fs from 'fs';
import path from 'path';
import {
  GENESIS_HASH,
  computeEntryHash,
  verifyLedgerChain,
  type ChainableLedgerEntry,
} from '../src/lib/modules/ledger/hash-chain';
import { normalizePhoneNumber } from '../src/lib/modules/ledger/phone';

console.log('🧪 Running DukaanMitra Ledger Integrity, Rules & Archive Tests...\n');

// 1. Phone normalization tests
assert.strictEqual(normalizePhoneNumber('9876543210'), '+919876543210');
assert.strictEqual(normalizePhoneNumber('09876543210'), '+919876543210');
assert.strictEqual(normalizePhoneNumber('+91 98765-43210'), '+919876543210');
assert.throws(() => normalizePhoneNumber('abc'), /Invalid customer phone number/);
console.log('   ✓ Phone normalization passed');

// 2. Deterministic SHA-256 hash chaining tests
const hashA = computeEntryHash({
  sequenceNumber: 1,
  previousHash: GENESIS_HASH,
  shopId: 'shop-1',
  entryId: 'e1',
  customerPhone: '+919876543210',
  amount: 250,
  type: 'credit',
  item: 'Rice',
  source: 'app',
  correlationId: 'corr-1',
  recordedAt: '2026-04-28T10:00:00.000Z',
});
const hashA2 = computeEntryHash({
  sequenceNumber: 1,
  previousHash: GENESIS_HASH,
  shopId: 'shop-1',
  entryId: 'e1',
  customerPhone: '+919876543210',
  amount: 250.0,
  type: 'credit',
  item: 'Rice',
  source: 'app',
  correlationId: 'corr-1',
  recordedAt: '2026-04-28T10:00:00.000Z',
});
assert.strictEqual(hashA, hashA2, 'Hashes must be deterministic across float representations');
assert.strictEqual(hashA.length, 64, 'SHA-256 hex digest must be 64 chars');

const hashB = computeEntryHash({
  sequenceNumber: 2,
  previousHash: hashA,
  shopId: 'shop-1',
  entryId: 'e2',
  customerPhone: '+919876543210',
  amount: 100,
  type: 'payment',
  item: 'Cash',
  source: 'app',
  correlationId: 'corr-2',
  recordedAt: '2026-04-28T11:00:00.000Z',
});

const validEntries: ChainableLedgerEntry[] = [
  {
    id: 'e1',
    shop_id: 'shop-1',
    customerPhone: '+919876543210',
    amount: 250,
    type: 'credit',
    item: 'Rice',
    source: 'app',
    correlationId: 'corr-1',
    sequenceNumber: 1,
    previousHash: GENESIS_HASH,
    entryHash: hashA,
    recordedAt: '2026-04-28T10:00:00.000Z',
  },
  {
    id: 'e2',
    shop_id: 'shop-1',
    customerPhone: '+919876543210',
    amount: 100,
    type: 'payment',
    item: 'Cash',
    source: 'app',
    correlationId: 'corr-2',
    sequenceNumber: 2,
    previousHash: hashA,
    entryHash: hashB,
    recordedAt: '2026-04-28T11:00:00.000Z',
  },
];

// 3. Chain verification states: uninitialized, healthy, compromised
const emptyResult = verifyLedgerChain([], null);
assert.strictEqual(emptyResult.status, 'uninitialized');
assert.strictEqual(emptyResult.entryCount, 0);

const healthyResult = verifyLedgerChain(validEntries, hashB);
assert.strictEqual(healthyResult.status, 'healthy');
assert.strictEqual(healthyResult.rootHash, hashB);
assert.strictEqual(healthyResult.entryCount, 2);

// Tampered amount
const tampered = validEntries.map((e, i) => (i === 0 ? { ...e, amount: 9999 } : e));
const tamperedResult = verifyLedgerChain(tampered, hashB);
assert.strictEqual(tamperedResult.status, 'compromised');
assert.strictEqual(tamperedResult.reason, 'ENTRY_HASH_MISMATCH');

// Deleted entry (gap)
const deletedResult = verifyLedgerChain([validEntries[1]], hashB);
assert.strictEqual(deletedResult.status, 'compromised');
assert.strictEqual(deletedResult.reason, 'SEQUENCE_GAP_OR_DUPLICATE');

// Root hash divergence
const rootMismatch = verifyLedgerChain(validEntries, 'f'.repeat(64));
assert.strictEqual(rootMismatch.status, 'compromised');
assert.strictEqual(rootMismatch.reason, 'ROOT_HASH_MISMATCH');

console.log('   ✓ Hash-chain determinism and replay verification passed (uninitialized/healthy/compromised)');

// 4. Hardened Firestore rules assertions
const rulesPath = path.resolve(__dirname, '../firestore.rules');
const rulesContent = fs.readFileSync(rulesPath, 'utf8');

assert(
  /match \/ledger\/\{ledgerId\}\s*\{[^}]*allow create:\s*if false;[^}]*allow update, delete:\s*if false;/s.test(
    rulesContent
  ),
  'shops/{shopId}/ledger/{ledgerId} must deny client create, update, and delete'
);
assert(
  rulesContent.includes("'integrityStatus'") &&
    rulesContent.includes("'lastVerifiedAt'") &&
    rulesContent.includes("'ledgerRootHash'") &&
    rulesContent.includes("'ledgerEntryCount'"),
  'Shop owner update rule must protect integrity metadata fields'
);
assert(
  rulesContent.includes("'totalUdhaar'") &&
    rulesContent.includes("'total_spent'") &&
    rulesContent.includes("'visit_count'"),
  'Customer profile update rule must block balance mutations'
);
assert(
  /match \/customers\/\{customerId\}\s*\{[^}]*allow delete:\s*if false;/s.test(rulesContent),
  'Customer deletion must be denied for clients'
);
assert(
  /match \/shops\/\{shopId\}\s*\{[^}]*allow delete:\s*if isSuperAdmin\(\);/s.test(rulesContent),
  'Shop deletion must be restricted to super_admin only'
);
console.log('   ✓ Hardened Firestore security rules verified');

// 5. Supabase archive-before-prune migration assertions
const migrationPath = path.resolve(
  __dirname,
  '../supabase/migrations/20260428_ingestion_events_archive_retention.sql'
);
const sql = fs.readFileSync(migrationPath, 'utf8');

assert(sql.includes('CREATE TABLE IF NOT EXISTS public.ingestion_events_archive'));
assert(sql.includes('BEFORE UPDATE OR DELETE ON public.ingestion_events_archive'));
assert(sql.includes('INSERT INTO public.ingestion_events_archive'));
assert(sql.includes('DELETE FROM public.ingestion_events'));
assert(sql.includes("INTERVAL '90 days'"));
assert(!sql.includes('VACUUM ANALYZE'), 'PL/pgSQL function must not call VACUUM inside transaction');
console.log('   ✓ Supabase archive-before-prune migration verified');

console.log('\n🎉 ALL LEDGER INTEGRITY, RULES & ARCHIVE TESTS PASSED!\n');
