import crypto from 'crypto';

/**
 * Deterministic SHA-256 hash chaining for DukaanMitra khata ledger entries.
 *
 * Uses sorted-key canonical JSON serialization and fixed-precision (2 decimal)
 * amounts so hashes match identically across Node, Next.js, and replay scripts.
 */

export const GENESIS_HASH = '0'.repeat(64);
export const HASH_ALGORITHM = 'SHA-256';

export interface LedgerHashInput {
  sequenceNumber: number;
  previousHash: string;
  shopId: string;
  entryId: string;
  customerPhone: string;
  amount: number;
  type: 'credit' | 'payment';
  item: string;
  source: string;
  correlationId: string;
  recordedAt: string;
}

export interface ChainableLedgerEntry {
  id?: string;
  shop_id?: string;
  customerPhone?: string;
  amount?: number;
  type?: 'credit' | 'payment' | string;
  item?: string;
  source?: string;
  correlationId?: string;
  sequenceNumber?: number;
  previousHash?: string;
  entryHash?: string;
  recordedAt?: string;
}

export type IntegrityVerificationStatus = 'healthy' | 'uninitialized' | 'compromised';

export interface ChainVerificationResult {
  status: IntegrityVerificationStatus;
  rootHash: string | null;
  entryCount: number;
  brokenAtSequence?: number;
  reason?: string;
}

export function formatCanonicalAmount(amount: number): string {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) {
    throw new Error('Ledger amount must be a finite number.');
  }
  return amount.toFixed(2);
}

/**
 * Produces a deterministic canonical JSON string with keys in alphabetical order.
 */
export function canonicalizeLedgerPayload(input: LedgerHashInput): string {
  const normalized: Record<string, string | number> = {
    amount: formatCanonicalAmount(input.amount),
    correlationId: String(input.correlationId),
    customerPhone: String(input.customerPhone),
    entryId: String(input.entryId),
    item: String(input.item),
    previousHash: String(input.previousHash),
    recordedAt: String(input.recordedAt),
    sequenceNumber: Number(input.sequenceNumber),
    shopId: String(input.shopId),
    source: String(input.source),
    type: String(input.type),
  };

  const sortedKeys = Object.keys(normalized).sort();
  const ordered: Record<string, string | number> = {};
  for (const key of sortedKeys) {
    ordered[key] = normalized[key];
  }

  return JSON.stringify(ordered);
}

/**
 * Computes the deterministic SHA-256 hex digest for a ledger entry.
 */
export function computeEntryHash(input: LedgerHashInput): string {
  const canonical = canonicalizeLedgerPayload(input);
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/**
 * Replays and validates an entire shop ledger chain.
 *
 * - Empty ledger -> 'uninitialized'
 * - Contiguous sequences starting at 1, valid previousHash links, valid SHA-256
 *   recomputation, and matching expectedRootHash (when supplied) -> 'healthy'
 * - Any gap, missing hash, hash mismatch, or root hash divergence -> 'compromised'
 */
export function verifyLedgerChain(
  entries: ChainableLedgerEntry[],
  expectedRootHash?: string | null
): ChainVerificationResult {
  if (!entries || entries.length === 0) {
    if (expectedRootHash) {
      return {
        status: 'compromised',
        rootHash: null,
        entryCount: 0,
        brokenAtSequence: 1,
        reason: 'ROOT_HASH_WITHOUT_ENTRIES',
      };
    }
    return {
      status: 'uninitialized',
      rootHash: null,
      entryCount: 0,
    };
  }

  // Ensure every entry has valid integer sequenceNumber before sorting
  for (const entry of entries) {
    if (
      typeof entry.sequenceNumber !== 'number' ||
      !Number.isInteger(entry.sequenceNumber) ||
      entry.sequenceNumber < 1
    ) {
      return {
        status: 'compromised',
        rootHash: expectedRootHash || null,
        entryCount: entries.length,
        brokenAtSequence: 1,
        reason: 'MISSING_SEQUENCE_NUMBER',
      };
    }
  }

  const sorted = [...entries].sort(
    (a, b) => (a.sequenceNumber as number) - (b.sequenceNumber as number)
  );

  let expectedPreviousHash = GENESIS_HASH;
  let lastValidHash: string | null = null;

  for (let idx = 0; idx < sorted.length; idx++) {
    const entry = sorted[idx];
    const expectedSequence = idx + 1;

    if (entry.sequenceNumber !== expectedSequence) {
      return {
        status: 'compromised',
        rootHash: lastValidHash,
        entryCount: sorted.length,
        brokenAtSequence: expectedSequence,
        reason: 'SEQUENCE_GAP_OR_DUPLICATE',
      };
    }

    if (!entry.entryHash || !entry.previousHash || !entry.recordedAt) {
      return {
        status: 'compromised',
        rootHash: lastValidHash,
        entryCount: sorted.length,
        brokenAtSequence: expectedSequence,
        reason: 'MISSING_HASH_METADATA',
      };
    }

    if (entry.previousHash !== expectedPreviousHash) {
      return {
        status: 'compromised',
        rootHash: lastValidHash,
        entryCount: sorted.length,
        brokenAtSequence: expectedSequence,
        reason: 'PREVIOUS_HASH_MISMATCH',
      };
    }

    if (entry.type !== 'credit' && entry.type !== 'payment') {
      return {
        status: 'compromised',
        rootHash: lastValidHash,
        entryCount: sorted.length,
        brokenAtSequence: expectedSequence,
        reason: 'INVALID_ENTRY_TYPE',
      };
    }

    if (
      typeof entry.amount !== 'number' ||
      !Number.isFinite(entry.amount) ||
      !entry.id ||
      !entry.shop_id ||
      !entry.customerPhone ||
      !entry.correlationId
    ) {
      return {
        status: 'compromised',
        rootHash: lastValidHash,
        entryCount: sorted.length,
        brokenAtSequence: expectedSequence,
        reason: 'CORRUPTED_ENTRY_FIELDS',
      };
    }

    const recomputed = computeEntryHash({
      sequenceNumber: entry.sequenceNumber,
      previousHash: entry.previousHash,
      shopId: entry.shop_id,
      entryId: entry.id,
      customerPhone: entry.customerPhone,
      amount: entry.amount,
      type: entry.type,
      item: entry.item ?? 'Saman',
      source: entry.source ?? 'app',
      correlationId: entry.correlationId,
      recordedAt: entry.recordedAt,
    });

    if (recomputed !== entry.entryHash) {
      return {
        status: 'compromised',
        rootHash: lastValidHash,
        entryCount: sorted.length,
        brokenAtSequence: expectedSequence,
        reason: 'ENTRY_HASH_MISMATCH',
      };
    }

    expectedPreviousHash = entry.entryHash;
    lastValidHash = entry.entryHash;
  }

  if (expectedRootHash && lastValidHash !== expectedRootHash) {
    return {
      status: 'compromised',
      rootHash: lastValidHash,
      entryCount: sorted.length,
      brokenAtSequence: sorted.length,
      reason: 'ROOT_HASH_MISMATCH',
    };
  }

  return {
    status: 'healthy',
    rootHash: lastValidHash,
    entryCount: sorted.length,
  };
}
