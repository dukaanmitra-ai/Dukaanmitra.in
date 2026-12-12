import assert from 'assert';
import { LedgerMirrorService, normalizeMirrorPhone } from '../src/core/services/ledger-mirror.service';

console.log('🧪 Running Core-Engine LedgerMirrorService Tests...\n');

// In-memory Prisma mock supporting $transaction, ledgerEntry, and customer
function createMockPrisma() {
  const customers = new Map<string, any>();
  const entriesByCorrelation = new Map<string, any>();
  let idSeq = 1;

  const tx = {
    ledgerEntry: {
      findUnique: async ({ where, include }: any) => {
        const entry = entriesByCorrelation.get(where.correlationId);
        if (!entry) return null;
        if (include?.customer) {
          const customer = Array.from(customers.values()).find((c) => c.id === entry.customerId);
          return { ...entry, customer };
        }
        return entry;
      },
      create: async ({ data }: any) => {
        const record = { id: `le_${idSeq++}`, createdAt: new Date(), ...data };
        entriesByCorrelation.set(data.correlationId, record);
        return record;
      },
    },
    customer: {
      upsert: async ({ where, create, update }: any) => {
        const existing = customers.get(where.phone);
        if (!existing) {
          const record = { id: `cust_${idSeq++}`, ...create };
          customers.set(where.phone, record);
          return record;
        }
        if (update.name) existing.name = update.name;
        if (update.totalUdhaar?.increment !== undefined) {
          existing.totalUdhaar = Number((existing.totalUdhaar + update.totalUdhaar.increment).toFixed(2));
        }
        if (update.totalSales?.increment !== undefined) {
          existing.totalSales = Number((existing.totalSales + update.totalSales.increment).toFixed(2));
        }
        if (update.totalOrders?.increment !== undefined) {
          existing.totalOrders += update.totalOrders.increment;
        }
        if (update.lastOrderAt) existing.lastOrderAt = update.lastOrderAt;
        return existing;
      },
    },
  };

  return {
    $transaction: async (fn: any) => fn(tx),
    _state: { customers, entriesByCorrelation },
  };
}

async function run() {
  // 1. Phone normalization
  assert.strictEqual(normalizeMirrorPhone('9876543210'), '+919876543210');
  assert.strictEqual(normalizeMirrorPhone('09876543210'), '+919876543210');
  assert.strictEqual(normalizeMirrorPhone('+91 98765-43210'), '+919876543210');
  console.log('   ✓ Phone normalization matches canonical E.164 format');

  const prisma = createMockPrisma();
  const service = new LedgerMirrorService(prisma as any);

  const hash1 = 'a'.repeat(64);
  const hash2 = 'b'.repeat(64);
  const genesis = '0'.repeat(64);

  // 2. First credit entry creates customer and updates totalUdhaar
  const first = await service.mirrorEntry({
    correlationId: 'corr-1',
    firestoreEntryId: 'fs-entry-1',
    shopId: 'shop-1',
    customerPhone: '9876543210',
    customerName: 'Ravi Kumar',
    amount: 500,
    type: 'credit',
    item: 'Atta 10kg',
    source: 'app',
    sequenceNumber: 1,
    previousHash: genesis,
    entryHash: hash1,
    recordedAt: '2026-04-28T10:00:00.000Z',
  });

  assert.strictEqual(first.idempotent, false);
  assert.strictEqual(first.customerTotalUdhaar, 500);
  console.log('   ✓ First credit entry mirrored with customer totalUdhaar = 500');

  // 3. Replaying same correlationId is idempotent and does NOT double-count
  const replay = await service.mirrorEntry({
    correlationId: 'corr-1',
    firestoreEntryId: 'fs-entry-1',
    shopId: 'shop-1',
    customerPhone: '+919876543210',
    customerName: 'Ravi Kumar',
    amount: 500,
    type: 'credit',
    item: 'Atta 10kg',
    source: 'app',
    sequenceNumber: 1,
    previousHash: genesis,
    entryHash: hash1,
    recordedAt: '2026-04-28T10:00:00.000Z',
  });

  assert.strictEqual(replay.idempotent, true);
  assert.strictEqual(replay.entryId, first.entryId);
  assert.strictEqual(replay.customerTotalUdhaar, 500);
  assert.strictEqual(prisma._state.entriesByCorrelation.size, 1);
  console.log('   ✓ Duplicate correlationId handled idempotently (no double-counting)');

  // 4. Payment entry decrements totalUdhaar accurately
  const payment = await service.mirrorEntry({
    correlationId: 'corr-2',
    firestoreEntryId: 'fs-entry-2',
    shopId: 'shop-1',
    customerPhone: '09876543210',
    amount: 150.5,
    type: 'payment',
    item: 'UPI Payment',
    source: 'app',
    sequenceNumber: 2,
    previousHash: hash1,
    entryHash: hash2,
    recordedAt: '2026-04-28T11:00:00.000Z',
  });

  assert.strictEqual(payment.idempotent, false);
  assert.strictEqual(payment.customerTotalUdhaar, 349.5);
  assert.strictEqual(prisma._state.customers.size, 1);
  console.log('   ✓ Payment entry decremented customer totalUdhaar to 349.5');

  // 5. Validation rejects invalid payloads
  let rejected = false;
  try {
    await service.mirrorEntry({
      correlationId: 'corr-bad',
      shopId: 'shop-1',
      customerPhone: '9876543210',
      amount: -50,
      type: 'credit',
      sequenceNumber: 3,
      previousHash: hash2,
      entryHash: 'short',
      recordedAt: '2026-04-28T12:00:00.000Z',
    });
  } catch {
    rejected = true;
  }
  assert.strictEqual(rejected, true, 'Invalid payload must be rejected');
  console.log('   ✓ Invalid mirror payloads rejected by Zod validation');

  console.log('\n🎉 ALL LEDGER MIRROR TESTS PASSED!\n');
}

run().catch((err) => {
  console.error('❌ LedgerMirrorService test failed:', err);
  process.exit(1);
});
