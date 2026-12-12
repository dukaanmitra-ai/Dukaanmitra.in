
import { adminDb } from '@/lib/firebase-admin';
import { FieldValue } from 'firebase-admin/firestore';
import { LedgerEntry } from '@/docs/backend-types';
import { AuditService } from '../../audit/services/audit-service';
import { publishServerEvent } from '@/lib/services/server-event-publisher';
import {
  GENESIS_HASH,
  HASH_ALGORITHM,
  computeEntryHash,
} from '../hash-chain';
import { normalizePhoneNumber } from '../phone';
import {
  enqueueLedgerSyncRetry,
  mirrorLedgerEntryToCoreEngine,
  type LedgerMirrorPayload,
} from './core-engine-sync';
import crypto from 'crypto';

export interface AddLedgerEntryResult {
  entryId: string;
  sequenceNumber: number;
  previousHash: string;
  entryHash: string;
  correlationId: string;
  recordedAt: string;
  customerPhone: string;
  mirrored: boolean;
}

/**
 * LedgerService: The Customer Memory Custodian.
 *
 * Manages the entire lifecycle of a customer transaction and state with
 * deterministic SHA-256 hash chaining and PostgreSQL mirroring.
 * Transition: NEW -> REGULAR -> LOYAL (VIP).
 */
export class LedgerService {
  static async addEntry(
    actor: { id: string; role: string; shopId?: string },
    shopId: string,
    payload: {
      customerPhone: string;
      customerName?: string;
      amount: number;
      item?: string;
      type: 'credit' | 'payment';
      source: LedgerEntry['source'];
    },
    correlationId: string = crypto.randomUUID()
  ): Promise<AddLedgerEntryResult> {
    // Permission check (strict tenant isolation)
    if (actor.role !== 'super_admin' && actor.shopId !== shopId && actor.role !== 'system') {
      throw new Error('[LedgerService] Tenant isolation violation.');
    }

    if (typeof payload.amount !== 'number' || !Number.isFinite(payload.amount) || payload.amount <= 0) {
      throw new Error('[LedgerService] Amount must be a positive finite number.');
    }

    if (payload.type !== 'credit' && payload.type !== 'payment') {
      throw new Error('[LedgerService] Transaction type must be credit or payment.');
    }

    const normalizedPhone = normalizePhoneNumber(payload.customerPhone);
    const normalizedAmount = Number(payload.amount.toFixed(2));
    const itemText = (payload.item || 'Saman').trim() || 'Saman';
    const source = payload.source || 'app';

    const shopRef = adminDb.collection('shops').doc(shopId);
    const ledgerRef = shopRef.collection('ledger').doc();
    const entryId = ledgerRef.id;

    const committed = await adminDb.runTransaction(async (transaction) => {
      const shopDoc = await transaction.get(shopRef);
      if (!shopDoc.exists) throw new Error('Shop not found');

      const shopData = shopDoc.data()!;
      // Revenue & Integrity Gate
      if (
        shopData.status === 'locked' ||
        shopData.status === 'suspended' ||
        shopData.status === 'integrity_lock'
      ) {
        throw new Error('[LedgerService] Subscription expired or shop locked.');
      }

      const udhaarImpact = payload.type === 'credit' ? normalizedAmount : -normalizedAmount;
      const customerRef = shopRef.collection('customers').doc(normalizedPhone);
      const customerDoc = await transaction.get(customerRef);

      const previousHash =
        typeof shopData.ledgerRootHash === 'string' && shopData.ledgerRootHash.length > 0
          ? shopData.ledgerRootHash
          : GENESIS_HASH;
      const currentEntryCount =
        typeof shopData.ledgerEntryCount === 'number' && Number.isInteger(shopData.ledgerEntryCount)
          ? shopData.ledgerEntryCount
          : 0;
      const sequenceNumber = currentEntryCount + 1;
      const recordedAt = new Date().toISOString();

      const entryHash = computeEntryHash({
        sequenceNumber,
        previousHash,
        shopId,
        entryId,
        customerPhone: normalizedPhone,
        amount: normalizedAmount,
        type: payload.type,
        item: itemText,
        source,
        correlationId,
        recordedAt,
      });

      const resolvedCustomerName =
        payload.customerName?.trim() ||
        customerDoc.data()?.name ||
        `Grahak ${normalizedPhone.slice(-4)}`;

      // 1. Record the hash-chained Transaction
      transaction.set(ledgerRef, {
        id: entryId,
        shop_id: shopId,
        actorId: actor.id,
        customerPhone: normalizedPhone,
        customerName: resolvedCustomerName,
        amount: normalizedAmount,
        item: itemText,
        type: payload.type,
        source,
        correlationId,
        sequenceNumber,
        previousHash,
        entryHash,
        hashAlgorithm: HASH_ALGORITHM,
        recordedAt,
        createdAt: FieldValue.serverTimestamp(),
      });

      // 2. Update the "Customer Memory" (Lifecycle Engine)
      if (!customerDoc.exists) {
        transaction.set(customerRef, {
          shop_id: shopId,
          phone: normalizedPhone,
          name: resolvedCustomerName,
          totalUdhaar: udhaarImpact,
          total_spent: normalizedAmount,
          visit_count: 1,
          status: 'NEW',
          first_visit: FieldValue.serverTimestamp(),
          last_visit: FieldValue.serverTimestamp(),
          lastPaymentDate: payload.type === 'payment' ? FieldValue.serverTimestamp() : null,
          reminderCount: 0,
          created_at: FieldValue.serverTimestamp(),
          updated_at: FieldValue.serverTimestamp(),
        });
      } else {
        const currentVisits = (customerDoc.data()?.visit_count || 0) + 1;
        let newStatus = 'REGULAR';
        if (currentVisits >= 5) newStatus = 'LOYAL'; // VIP Threshold

        const customerUpdate: Record<string, unknown> = {
          totalUdhaar: FieldValue.increment(udhaarImpact),
          total_spent: FieldValue.increment(normalizedAmount),
          visit_count: FieldValue.increment(1),
          status: newStatus,
          last_visit: FieldValue.serverTimestamp(),
          updated_at: FieldValue.serverTimestamp(),
        };

        if (payload.type === 'payment') {
          customerUpdate.lastPaymentDate = FieldValue.serverTimestamp();
          customerUpdate.reminderCount = 0;
        }

        transaction.update(customerRef, customerUpdate);
      }

      // 3. Atomically advance Shop integrity metadata and impact metrics
      transaction.update(shopRef, {
        ledgerRootHash: entryHash,
        integrityStatus: 'healthy',
        lastVerifiedAt: FieldValue.serverTimestamp(),
        ledgerEntryCount: sequenceNumber,
        lastActive: FieldValue.serverTimestamp(),
        'impact_metrics.total_entries': FieldValue.increment(1),
        'impact_metrics.total_recovery_inr':
          payload.type === 'payment'
            ? FieldValue.increment(normalizedAmount)
            : FieldValue.increment(0),
      });

      return {
        entryId,
        sequenceNumber,
        previousHash,
        entryHash,
        recordedAt,
        customerName: resolvedCustomerName,
      };
    });

    // Log for Audit
    await AuditService.log({
      actorId: actor.id,
      actorRole: actor.role,
      action: 'ledger:entry:create',
      targetType: 'ledger',
      targetId: committed.entryId,
      shopId,
      correlationId,
      after: {
        ...payload,
        customerPhone: normalizedPhone,
        amount: normalizedAmount,
        sequenceNumber: committed.sequenceNumber,
        entryHash: committed.entryHash,
      },
    });

    // Forward signed KHATA_PARSED event to core-engine transactional outbox
    await publishServerEvent({
      type: 'KHATA_PARSED',
      source: 'APP',
      idempotencyKey: `ledger:${shopId}:${committed.entryId}`,
      actor: {
        id: actor.id,
        role: actor.role,
      },
      payload: {
        shopId,
        entryId: committed.entryId,
        customerPhone: normalizedPhone,
        customerName: committed.customerName,
        amount: normalizedAmount,
        entryType: payload.type,
        item: itemText,
        source,
        sequenceNumber: committed.sequenceNumber,
        entryHash: committed.entryHash,
      },
      metadata: {
        correlationId,
        sourceModule: 'ledger',
      },
    });

    // Mirror committed entry idempotently to core-engine PostgreSQL; enqueue retry on failure
    const mirrorPayload: LedgerMirrorPayload = {
      correlationId,
      firestoreEntryId: committed.entryId,
      shopId,
      customerPhone: normalizedPhone,
      customerName: committed.customerName,
      amount: normalizedAmount,
      type: payload.type,
      item: itemText,
      source,
      sequenceNumber: committed.sequenceNumber,
      previousHash: committed.previousHash,
      entryHash: committed.entryHash,
      recordedAt: committed.recordedAt,
    };

    const mirrorResult = await mirrorLedgerEntryToCoreEngine(mirrorPayload);
    if (!mirrorResult.mirrored) {
      try {
        await enqueueLedgerSyncRetry(
          mirrorPayload,
          mirrorResult.error || 'Unknown mirror error'
        );
      } catch (outboxError) {
        console.error('[LedgerService] Failed to enqueue ledger sync retry:', outboxError);
      }
    }

    return {
      entryId: committed.entryId,
      sequenceNumber: committed.sequenceNumber,
      previousHash: committed.previousHash,
      entryHash: committed.entryHash,
      correlationId,
      recordedAt: committed.recordedAt,
      customerPhone: normalizedPhone,
      mirrored: mirrorResult.mirrored,
    };
  }
}
