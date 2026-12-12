'use server';

import { ai } from '@/ai/genkit';
import { z } from 'zod';
import { adminDb } from '@/lib/firebase-admin';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import {
  LEDGER_SYNC_OUTBOX_COLLECTION,
  mirrorLedgerEntryToCoreEngine,
  type LedgerMirrorPayload,
} from '@/lib/modules/ledger/services/core-engine-sync';

const MAX_LEDGER_SYNC_RETRIES = 5;

/**
 * Autonomous Self-Healing Flow.
 * Recovery Engine for Stage-5 Architecture.
 * Fixes "Stuck" interactions, retries failed messaging ops, and replays
 * failed PostgreSQL ledger mirror records.
 */
const selfHealingFlow = ai.defineFlow(
  {
    name: 'selfHealingFlow',
    inputSchema: z.void(),
    outputSchema: z.object({
      healedInteractions: z.number(),
      healedOutbox: z.number(),
      healedLedgerSync: z.number(),
    }),
  },
  async () => {
    console.log('[SelfHealing] Starting autonomous recovery job...');
    
    // 1. Recovery: Stuck interactions (> 1 hour in 'received' or 'processing')
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
    const stuckInteractions = await adminDb.collection('interactions')
        .where('processing_status', 'in', ['received', 'processing'])
        .where('created_at', '<', Timestamp.fromDate(oneHourAgo))
        .limit(50)
        .get();

    let healedInteractions = 0;
    for (const doc of stuckInteractions.docs) {
        await doc.ref.update({
            processing_status: 'failed',
            error_details: 'Auto-escalated: Stuck process detected during self-healing.',
            updated_at: FieldValue.serverTimestamp()
        });
        healedInteractions++;
    }

    // 2. Recovery: Failed WhatsApp Outbox (Retry up to 3 times)
    const failedOutbox = await adminDb.collection('whatsapp_outbox')
        .where('status', '==', 'failed')
        .limit(20)
        .get();

    let healedOutbox = 0;
    for (const doc of failedOutbox.docs) {
        const data = doc.data();
        if ((data.retryCount || 0) < 3) {
            await doc.ref.update({
                status: 'pending',
                retryCount: FieldValue.increment(1),
                updated_at: FieldValue.serverTimestamp()
            });
            healedOutbox++;
        }
    }

    // 3. Recovery: Failed PostgreSQL Ledger Mirror Outbox (Retry up to 5 times)
    const failedLedgerSyncs = await adminDb.collection(LEDGER_SYNC_OUTBOX_COLLECTION)
        .where('status', '==', 'failed')
        .limit(20)
        .get();

    let healedLedgerSync = 0;
    for (const doc of failedLedgerSyncs.docs) {
        const data = doc.data();
        const retryCount = typeof data.retryCount === 'number' ? data.retryCount : 0;
        if (retryCount >= MAX_LEDGER_SYNC_RETRIES) {
            await doc.ref.update({
                status: 'dead_letter',
                updated_at: FieldValue.serverTimestamp(),
            });
            continue;
        }

        const payload = data.payload as LedgerMirrorPayload | undefined;
        if (!payload) {
            await doc.ref.update({
                status: 'dead_letter',
                lastError: 'Missing mirror payload in outbox record.',
                updated_at: FieldValue.serverTimestamp(),
            });
            continue;
        }

        const result = await mirrorLedgerEntryToCoreEngine(payload);
        if (result.mirrored) {
            await doc.ref.update({
                status: 'synced',
                synced_at: FieldValue.serverTimestamp(),
                updated_at: FieldValue.serverTimestamp(),
                lastError: null,
            });
            healedLedgerSync++;
        } else {
            const nextRetry = retryCount + 1;
            await doc.ref.update({
                status: nextRetry >= MAX_LEDGER_SYNC_RETRIES ? 'dead_letter' : 'failed',
                retryCount: FieldValue.increment(1),
                lastError: result.error || 'Mirror retry failed',
                updated_at: FieldValue.serverTimestamp(),
            });
        }
    }

    return { healedInteractions, healedOutbox, healedLedgerSync };
  }
);

export async function runSelfHealing() {
    return selfHealingFlow();
}
