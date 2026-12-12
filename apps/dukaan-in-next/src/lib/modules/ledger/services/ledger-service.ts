import { LedgerEntry } from '@/docs/backend-types';
import { recordCoreLedgerEntry } from '@/lib/services/core-engine-client';
import crypto from 'crypto';

/**
 * LedgerService: The Customer Memory Custodian.
 *
 * Routes all khata ledger writes through core-engine PostgreSQL APIs with
 * idempotency keys, 5-tier RBAC, atomic balance updates, and durable n8n outbox events.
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
  ) {
    // Permission & tenant isolation check
    if (
      actor.role !== 'super_admin' &&
      actor.role !== 'finance' &&
      actor.shopId !== shopId &&
      actor.role !== 'system'
    ) {
      throw new Error('[LedgerService] Tenant isolation violation.');
    }

    const idempotencyKey = `ledger:${shopId}:${correlationId}`;

    try {
      const result = await recordCoreLedgerEntry(shopId, actor, {
        customerPhone: payload.customerPhone,
        customerName: payload.customerName,
        entryType: payload.type,
        amount: payload.amount,
        item: payload.item || 'Saman',
        source: payload.source || 'APP',
        idempotencyKey,
        correlationId,
      });

      return result.entryId;
    } catch (error: any) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.toLowerCase().includes('locked') || message.toLowerCase().includes('suspended')) {
        throw new Error('[LedgerService] Subscription expired or locked.');
      }
      if (error?.statusCode === 404 || message.toLowerCase().includes('not found')) {
        throw new Error('Shop not found');
      }
      throw error;
    }
  }
}
