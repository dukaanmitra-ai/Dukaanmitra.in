/**
 * Canonical phone number normalization for DukaanMitra khata records.
 *
 * Ensures every customer across dukaan-in-next, mitra-os-web, WhatsApp, and
 * core-engine PostgreSQL is uniquely identified by a normalized E.164 phone
 * number (e.g. "+919876543210") instead of display names.
 */

const DIGITS_ONLY = /\D/g;

export function normalizePhoneNumber(raw: string | null | undefined): string {
  if (typeof raw !== 'string') {
    throw new Error('Customer phone number is required.');
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('Customer phone number is required.');
  }

  const hasLeadingPlus = trimmed.startsWith('+');
  const digits = trimmed.replace(DIGITS_ONLY, '');

  // Standard 10-digit Indian mobile number
  if (!hasLeadingPlus && digits.length === 10) {
    return `+91${digits}`;
  }

  // Leading 0 + 10-digit Indian number (e.g. 09876543210)
  if (!hasLeadingPlus && digits.length === 11 && digits.startsWith('0')) {
    return `+91${digits.slice(1)}`;
  }

  // 91 + 10-digit Indian number without leading plus
  if (!hasLeadingPlus && digits.length === 12 && digits.startsWith('91')) {
    return `+${digits}`;
  }

  // International E.164 with leading plus (10 to 15 digits, fits Firestore rule length 10..16)
  if (hasLeadingPlus && digits.length >= 10 && digits.length <= 15) {
    return `+${digits}`;
  }

  // Plain international digits (11..15) without leading plus
  if (!hasLeadingPlus && digits.length >= 11 && digits.length <= 15) {
    return `+${digits}`;
  }

  throw new Error(
    `Invalid customer phone number "${raw}". Expected a 10-digit mobile number or valid E.164 phone number.`
  );
}

export function isValidPhoneNumber(raw: string | null | undefined): boolean {
  try {
    normalizePhoneNumber(raw);
    return true;
  } catch {
    return false;
  }
}
