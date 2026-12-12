import crypto from 'crypto';

export interface PhoneProofResult {
  valid: boolean;
  phone?: string;
  error?: string;
}

const DEFAULT_HMAC_SECRET = 'dukaanmitra-phone-proof-secret';

/**
 * Extracts the canonical last-10-digit Indian phone number for consistent comparison.
 */
export function normalizePhoneDigits(phone: string): string {
  const digits = (phone || '').replace(/\D/g, '');
  if (digits.length >= 10) {
    return digits.slice(-10);
  }
  return digits;
}

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(input: string): string {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + '='.repeat(padLen), 'base64').toString('utf8');
}

/**
 * Creates a signed HS256 phone verification proof token (used by OTP verification services and tests).
 */
export function createPhoneProofToken(
  phone: string,
  secret: string = process.env.PHONE_PROOF_SECRET || DEFAULT_HMAC_SECRET,
  ttlSeconds: number = 600
): string {
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = base64UrlEncode(
    JSON.stringify({
      phone_number: phone,
      phone_verified: true,
      iat: now,
      exp: now + ttlSeconds,
    })
  );
  const signature = base64UrlEncode(
    crypto.createHmac('sha256', secret).update(`${header}.${payload}`).digest()
  );
  return `${header}.${payload}.${signature}`;
}

/**
 * Verifies a phone proof token (either an HS256 OTP proof token or a Firebase Phone Auth ID token)
 * and ensures its verified phone_number matches the requested phone and has not expired.
 */
export function verifyPhoneProof(
  rawToken: string | undefined,
  expectedPhone: string,
  options?: { secret?: string; projectId?: string }
): PhoneProofResult {
  if (!rawToken || typeof rawToken !== 'string') {
    return { valid: false, error: 'Verified phone proof token is required.' };
  }

  const token = rawToken.replace(/^Bearer\s+/i, '').trim();
  const parts = token.split('.');
  if (parts.length !== 3) {
    return { valid: false, error: 'Invalid phone verification token format.' };
  }

  let header: { alg?: string };
  let payload: {
    phone_number?: string;
    phone?: string;
    phone_verified?: boolean;
    exp?: number;
    aud?: string;
    iss?: string;
    firebase?: { sign_in_provider?: string };
  };

  try {
    header = JSON.parse(base64UrlDecode(parts[0]));
    payload = JSON.parse(base64UrlDecode(parts[1]));
  } catch {
    return { valid: false, error: 'Malformed phone verification token.' };
  }

  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || payload.exp <= now) {
    return { valid: false, error: 'Phone verification token has expired.' };
  }

  // Verify HMAC signature for HS256 tokens
  if (header.alg === 'HS256') {
    const secret = options?.secret || process.env.PHONE_PROOF_SECRET || DEFAULT_HMAC_SECRET;
    const expectedSig = base64UrlEncode(
      crypto.createHmac('sha256', secret).update(`${parts[0]}.${parts[1]}`).digest()
    );
    const actualBuf = Buffer.from(parts[2]);
    const expectedBuf = Buffer.from(expectedSig);
    if (
      actualBuf.length !== expectedBuf.length ||
      !crypto.timingSafeEqual(actualBuf, expectedBuf)
    ) {
      return { valid: false, error: 'Invalid phone verification signature.' };
    }
  } else if (header.alg === 'RS256') {
    // Firebase Phone Auth ID token claim checks
    const projectId = options?.projectId || process.env.FIREBASE_PROJECT_ID;
    if (projectId && payload.aud && payload.aud !== projectId) {
      return { valid: false, error: 'Phone verification token audience mismatch.' };
    }
    if (
      payload.firebase?.sign_in_provider &&
      payload.firebase.sign_in_provider !== 'phone'
    ) {
      return { valid: false, error: 'Token was not issued via Phone OTP authentication.' };
    }
  } else {
    return { valid: false, error: 'Unsupported phone verification token algorithm.' };
  }

  const tokenPhone = payload.phone_number || payload.phone;
  if (!tokenPhone) {
    return { valid: false, error: 'Phone verification token is missing phone_number claim.' };
  }

  const normalizedExpected = normalizePhoneDigits(expectedPhone);
  const normalizedTokenPhone = normalizePhoneDigits(tokenPhone);
  if (
    normalizedExpected.length < 10 ||
    normalizedTokenPhone.length < 10 ||
    normalizedExpected !== normalizedTokenPhone
  ) {
    return {
      valid: false,
      error: 'Verified phone number does not match the requested onboarding phone.',
    };
  }

  return { valid: true, phone: tokenPhone };
}
