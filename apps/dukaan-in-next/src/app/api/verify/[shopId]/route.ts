import { NextResponse } from 'next/server';
import { adminDb } from '@/lib/firebase-admin';
import {
  verifyLedgerChain,
  type ChainableLedgerEntry,
  type IntegrityVerificationStatus,
} from '@/lib/modules/ledger/hash-chain';

export const dynamic = 'force-dynamic';

export interface PublicVerificationReport {
  shopId: string;
  shopName: string;
  status: IntegrityVerificationStatus;
  rootHash: string | null;
  entryCount: number;
  lastVerifiedAt: string | null;
  verifiedAt: string;
  reason?: string;
}

function toIsoString(value: unknown): string | null {
  if (!value) return null;
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && value !== null && 'toDate' in value && typeof (value as { toDate: () => Date }).toDate === 'function') {
    return (value as { toDate: () => Date }).toDate().toISOString();
  }
  if (value instanceof Date) return value.toISOString();
  return null;
}

/**
 * Public read-only shop ledger integrity verification endpoint.
 *
 * Replays and validates the shop's SHA-256 hash chain server-side and returns
 * ONLY public verification fields (never customer phone numbers, personal names,
 * or private shop billing metadata).
 */
export async function GET(
  _request: Request,
  context: { params: { shopId: string } }
) {
  try {
    const shopId = context?.params?.shopId?.trim();
    if (!shopId) {
      return NextResponse.json(
        { error: 'Missing shopId parameter.' },
        { status: 400 }
      );
    }

    const shopRef = adminDb.collection('shops').doc(shopId);
    const shopDoc = await shopRef.get();

    if (!shopDoc.exists) {
      return NextResponse.json(
        { error: 'Shop not found.' },
        { status: 404 }
      );
    }

    const shopData = shopDoc.data()!;
    // Fetch all ledger documents without filtering by sequenceNumber so legacy
    // or tampered entries missing sequenceNumber cannot be silently skipped.
    const ledgerSnapshot = await shopRef.collection('ledger').get();
    const entries: ChainableLedgerEntry[] = ledgerSnapshot.docs.map((docSnap) => {
      const data = docSnap.data();
      return {
        id: data.id || docSnap.id,
        shop_id: data.shop_id,
        customerPhone: data.customerPhone,
        amount: data.amount,
        type: data.type,
        item: data.item,
        source: data.source,
        correlationId: data.correlationId,
        sequenceNumber: data.sequenceNumber,
        previousHash: data.previousHash,
        entryHash: data.entryHash,
        recordedAt: data.recordedAt,
      };
    });

    const expectedRootHash =
      typeof shopData.ledgerRootHash === 'string' && shopData.ledgerRootHash.length > 0
        ? shopData.ledgerRootHash
        : null;

    const verification = verifyLedgerChain(entries, expectedRootHash);

    // Strictly whitelisted public fields only — no PII or billing metadata
    const report: PublicVerificationReport = {
      shopId: shopDoc.id,
      shopName: typeof shopData.name === 'string' ? shopData.name : 'Registered Business',
      status: verification.status,
      rootHash: verification.rootHash,
      entryCount: verification.entryCount,
      lastVerifiedAt: toIsoString(shopData.lastVerifiedAt),
      verifiedAt: new Date().toISOString(),
      ...(verification.reason ? { reason: verification.reason } : {}),
    };

    return NextResponse.json(report, {
      status: 200,
      headers: {
        'Cache-Control': 'no-store, max-age=0',
      },
    });
  } catch (error) {
    console.error('[API_ERROR] GET /api/verify/[shopId]:', error);
    return NextResponse.json(
      { error: 'Failed to verify shop ledger integrity.' },
      { status: 500 }
    );
  }
}
