import { ParsedTransaction } from '../types';
import { coreApi } from './coreApi';

const TYPE_MAP: Record<string, 'SALE' | 'UDHAAR' | 'PAYMENT'> = {
  sale: 'SALE',
  udhaar: 'UDHAAR',
  credit: 'UDHAAR',
  payment: 'PAYMENT',
};

export const logTransaction = async (storeId: string, parsed: ParsedTransaction) => {
  const canonicalType = TYPE_MAP[String(parsed.type).toLowerCase()] || 'SALE';
  return coreApi.createLedgerEntry(
    storeId,
    {
      type: canonicalType,
      amount: parsed.amount,
      mode: canonicalType === 'UDHAAR' ? 'UDHAAR' : 'CASH',
      source: 'APP',
      customerName: parsed.customerName || undefined,
      note: parsed.description || undefined,
    },
    { role: 'STORE_OWNER', storeId }
  );
};
