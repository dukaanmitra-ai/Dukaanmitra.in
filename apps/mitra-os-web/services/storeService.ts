import { auth } from '../firebase';
import { ParsedTransaction } from '../types';

const DIGITS_ONLY = /\D/g;

export function normalizeCustomerPhone(raw: string | null | undefined): string {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error('Customer phone number is required for ledger transactions.');
  }

  const trimmed = raw.trim();
  const hasLeadingPlus = trimmed.startsWith('+');
  const digits = trimmed.replace(DIGITS_ONLY, '');

  if (!hasLeadingPlus && digits.length === 10) {
    return `+91${digits}`;
  }
  if (!hasLeadingPlus && digits.length === 11 && digits.startsWith('0')) {
    return `+91${digits.slice(1)}`;
  }
  if (!hasLeadingPlus && digits.length === 12 && digits.startsWith('91')) {
    return `+${digits}`;
  }
  if (digits.length >= 10 && digits.length <= 15) {
    return `+${digits}`;
  }

  throw new Error(
    `Invalid customer phone number "${raw}". Expected a 10-digit mobile number or valid E.164 phone number.`
  );
}

export interface LogTransactionOptions {
  apiBaseUrl?: string;
  idToken?: string;
  fetchImpl?: typeof fetch;
  correlationId?: string;
}

export interface LogTransactionResponse {
  success: boolean;
  entryId: string;
  sequenceNumber: number;
  previousHash: string;
  entryHash: string;
  correlationId: string;
  customerPhone: string;
  mirrored: boolean;
}

function getDefaultLedgerApiBaseUrl(): string {
  const envBase =
    (typeof import.meta !== 'undefined' &&
      (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_LEDGER_API_URL) ||
    '';
  return envBase.replace(/\/+$/, '');
}

/**
 * Records a khata transaction via the authenticated server Ledger API backed by
 * LedgerService.addEntry. Always links customers by normalized phone number.
 */
export const logTransaction = async (
  storeId: string,
  parsed: ParsedTransaction,
  options: LogTransactionOptions = {}
): Promise<LogTransactionResponse> => {
  if (!storeId || !storeId.trim()) {
    throw new Error('storeId is required.');
  }

  const normalizedPhone = normalizeCustomerPhone(parsed.customerPhone);
  const ledgerType: 'credit' | 'payment' =
    parsed.type === 'udhaar' ? 'credit' : 'payment';

  const idToken = options.idToken ?? (await auth.currentUser?.getIdToken());
  if (!idToken) {
    throw new Error('Authentication required: unable to obtain Firebase ID token.');
  }

  const baseUrl = (options.apiBaseUrl ?? getDefaultLedgerApiBaseUrl()).replace(/\/+$/, '');
  const endpoint = `${baseUrl}/api/ledger/entries`;
  const fetchImpl = options.fetchImpl ?? fetch;

  const item =
    ('items' in parsed && parsed.items) ||
    parsed.description ||
    (parsed.type === 'sale' ? 'Cash Sale' : 'Saman');

  const response = await fetchImpl(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({
      shopId: storeId.trim(),
      customerPhone: normalizedPhone,
      customerName: parsed.customerName?.trim() || undefined,
      amount: parsed.amount,
      item,
      type: ledgerType,
      source: 'app',
      ...(options.correlationId ? { correlationId: options.correlationId } : {}),
    }),
  });

  const data = (await response.json().catch(() => ({}))) as Partial<LogTransactionResponse> & {
    message?: string;
  };

  if (!response.ok || !data.success) {
    throw new Error(data.message || `Failed to record ledger entry (${response.status}).`);
  }

  return data as LogTransactionResponse;
};
