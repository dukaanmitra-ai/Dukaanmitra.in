import crypto from 'crypto';

const DEFAULT_MAX_SKEW_SECONDS = 300;

export function timingSafeEqualHex(expected: string, actual: string): boolean {
  const expectedBuf = Buffer.from(expected, 'utf8');
  const actualBuf = Buffer.from(actual, 'utf8');
  if (expectedBuf.length !== actualBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

export function buildInternalSignaturePayload(
  timestamp: string,
  method: string,
  path: string,
  body = ''
): string {
  return `${timestamp}.${method.toUpperCase()}.${path}.${body}`;
}

export function signInternalRequest(
  secret: string,
  method: string,
  path: string,
  body = '',
  timestamp = String(Math.floor(Date.now() / 1000))
): { timestamp: string; signature: string } {
  const payload = buildInternalSignaturePayload(timestamp, method, path, body);
  const signature = crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('hex');
  return { timestamp, signature };
}

export interface InternalAuthResult {
  ok: boolean;
  status: number;
  message: string;
}

export function verifyInternalRequest(
  headers: Headers,
  method: string,
  path: string,
  body = '',
  secret = process.env.INTERNAL_SYNC_SECRET,
  nowSeconds = Math.floor(Date.now() / 1000),
  maxSkewSeconds = DEFAULT_MAX_SKEW_SECONDS
): InternalAuthResult {
  if (!secret) {
    return {
      ok: false,
      status: 503,
      message: 'INTERNAL_SYNC_SECRET is not configured.',
    };
  }

  const timestamp = headers.get('x-internal-timestamp');
  const signature = headers.get('x-internal-signature');

  if (!timestamp || !signature) {
    return {
      ok: false,
      status: 401,
      message: 'Missing internal authentication headers.',
    };
  }

  const parsedTs = Number(timestamp);
  if (!Number.isFinite(parsedTs) || Math.abs(nowSeconds - parsedTs) > maxSkewSeconds) {
    return {
      ok: false,
      status: 401,
      message: 'Expired or invalid internal request timestamp.',
    };
  }

  const expected = signInternalRequest(secret, method, path, body, timestamp).signature;
  if (!timingSafeEqualHex(expected, signature)) {
    return {
      ok: false,
      status: 401,
      message: 'Invalid internal request signature.',
    };
  }

  return { ok: true, status: 200, message: 'ok' };
}

export function verifyCronSecret(
  headers: Headers,
  expectedSecret = process.env.CRON_SECRET
): InternalAuthResult {
  if (!expectedSecret) {
    return {
      ok: false,
      status: 503,
      message: 'CRON_SECRET is not configured.',
    };
  }

  const authHeader = headers.get('authorization');
  const bearerToken = authHeader?.startsWith('Bearer ')
    ? authHeader.slice('Bearer '.length).trim()
    : null;
  const headerToken = headers.get('x-cron-secret')?.trim() || null;
  const provided = bearerToken || headerToken;

  if (!provided) {
    return {
      ok: false,
      status: 401,
      message: 'Missing cron authorization secret.',
    };
  }

  if (!timingSafeEqualHex(expectedSecret, provided)) {
    return {
      ok: false,
      status: 401,
      message: 'Invalid cron authorization secret.',
    };
  }

  return { ok: true, status: 200, message: 'ok' };
}
