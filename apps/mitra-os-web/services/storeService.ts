import { ParsedTransaction } from '../types';
import { coreEngineClient } from './coreEngineClient';

/**
 * Authoritative transaction logging routed through core-engine PostgreSQL API.
 * Direct browser Firestore writeBatch commits have been removed to prevent
 * cross-surface state drift.
 */
export const logTransaction = async (storeId: string, parsed: ParsedTransaction) => {
  const entryType =
    parsed.type === 'udhaar' ? 'credit' : parsed.type === 'payment' ? 'payment' : 'sale';

  return coreEngineClient.postLedgerEntry({
    storeId,
    customerName: parsed.customerName,
    entryType,
    amount: parsed.amount,
    description: parsed.description || '',
  });
};
