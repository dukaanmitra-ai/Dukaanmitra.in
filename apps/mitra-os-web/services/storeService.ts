import { coreApi } from './coreApi';
import { ParsedTransaction } from '../types';

export const logTransaction = async (storeId: string, parsed: ParsedTransaction) => {
  const itemText = ('items' in parsed && parsed.items) ? parsed.items : parsed.description || '';
  const canonicalType =
    parsed.type === 'udhaar'
      ? 'UDHAAR'
      : parsed.type === 'payment'
        ? 'PAYMENT'
        : 'SALE';

  return coreApi.createLedgerEntry(
    storeId,
    {
      type: canonicalType,
      amount: parsed.amount,
      mode: canonicalType === 'UDHAAR' ? 'UDHAAR' : 'CASH',
      source: 'APP',
      customerName: parsed.customerName || undefined,
      note: itemText || undefined,
    },
    { role: 'STORE_OWNER', storeId }
  );
};
