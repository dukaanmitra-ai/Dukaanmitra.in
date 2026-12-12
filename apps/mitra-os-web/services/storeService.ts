import { ParsedTransaction } from '../types';
import { coreEngineClient } from './coreEngineClient';

/**
 * Thin-client transaction logger.
 * Routes all ledger writes through core-engine PostgreSQL (/api/v1/ledger)
 * instead of performing direct browser-side Firebase Firestore writes.
 */
export const logTransaction = async (storeId: string, parsed: ParsedTransaction) => {
  const itemText =
    'items' in parsed && parsed.items ? parsed.items : parsed.description || '';

  const entryType =
    parsed.type === 'udhaar'
      ? 'UDHAAR'
      : parsed.type === 'payment'
        ? 'PAYMENT'
        : 'SALE';

  return coreEngineClient.postLedgerEntry({
    storeId,
    customerName: parsed.customerName || '',
    entryType,
    amount: parsed.amount,
    description: parsed.description || itemText,
  });
};
