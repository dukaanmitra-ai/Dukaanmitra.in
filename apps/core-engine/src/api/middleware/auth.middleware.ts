import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';

export interface RawBodyRequest extends Request {
  rawBody?: Buffer;
  authPrincipal?: {
    sub: string;
    role?: string;
    tenantId?: string;
  };
}

/**
 * Constant-time string comparison using crypto.timingSafeEqual.
 */
export function timingSafeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Returns raw request bytes captured by express.json({ verify }),
 * falling back to UTF-8 JSON serialization if rawBody was not attached.
 */
export function getRawBodyBuffer(req: RawBodyRequest): Buffer {
  if (Buffer.isBuffer(req.rawBody)) {
    return req.rawBody;
  }
  if (typeof req.body === 'string') {
    return Buffer.from(req.body, 'utf8');
  }
  return Buffer.from(JSON.stringify(req.body ?? {}), 'utf8');
}

/**
 * Computes and compares a `sha256=<hex>` HMAC signature against raw request bytes.
 */
export function verifyHmacSha256Signature(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  secret: string
): boolean {
  if (!signatureHeader) return false;
  const trimmed = signatureHeader.trim();
  const normalized = trimmed.startsWith('sha256=') ? trimmed : `sha256=${trimmed}`;
  const expected = `sha256=${crypto.createHmac('sha256', secret).update(rawBody).digest('hex')}`;
  return timingSafeEqualStrings(normalized, expected);
}

/**
 * Verifies Meta WhatsApp Cloud API `X-Hub-Signature-256` against raw request bytes.
 * Fails closed (503) if WHATSAPP_APP_SECRET / WHATSAPP_WEBHOOK_SECRET is unset.
 */
export function verifyMetaWhatsAppSignature(
  req: RawBodyRequest,
  res: Response,
  next: NextFunction
): void {
  const secret = process.env.WHATSAPP_APP_SECRET || process.env.WHATSAPP_WEBHOOK_SECRET;
  if (!secret) {
    res.status(503).json({
      success: false,
      error: 'Webhook verification secret is not configured',
    });
    return;
  }

  const signature = req.header('x-hub-signature-256');
  const rawBody = getRawBodyBuffer(req);

  if (!signature || !verifyHmacSha256Signature(rawBody, signature, secret)) {
    res.status(401).json({
      success: false,
      error: 'Unauthorized: invalid Meta WhatsApp webhook signature',
    });
    return;
  }

  next();
}

/**
 * Verifies OpenWA gateway webhook HMAC-SHA256 signature (`X-OpenWA-Signature` or `X-Hub-Signature-256`).
 * Fails closed (503) if OPENWA_WEBHOOK_SECRET / INTERNAL_HMAC_SECRET is unset.
 */
export function verifyOpenWaSignature(
  req: RawBodyRequest,
  res: Response,
  next: NextFunction
): void {
  const secret = process.env.OPENWA_WEBHOOK_SECRET || process.env.INTERNAL_HMAC_SECRET;
  if (!secret) {
    res.status(503).json({
      success: false,
      error: 'OpenWA webhook verification secret is not configured',
    });
    return;
  }

  const signature = req.header('x-openwa-signature') || req.header('x-hub-signature-256');
  const rawBody = getRawBodyBuffer(req);

  if (!signature || !verifyHmacSha256Signature(rawBody, signature, secret)) {
    res.status(401).json({
      success: false,
      error: 'Unauthorized: invalid OpenWA webhook signature',
    });
    return;
  }

  next();
}

function verifyHs256Jwt(
  token: string,
  secret: string
): { sub: string; role?: string; tenantId?: string } | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  const [headerB64, payloadB64, sigB64] = parts;
  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(`${headerB64}.${payloadB64}`)
    .digest('base64url');

  if (!timingSafeEqualStrings(sigB64, expectedSig)) {
    return null;
  }

  try {
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      sub?: string;
      role?: string;
      tenant_id?: string;
      shopId?: string;
      exp?: number;
    };
    if (typeof payload.exp === 'number' && payload.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return {
      sub: payload.sub || 'authenticated-client',
      role: payload.role,
      tenantId: payload.tenant_id || payload.shopId,
    };
  } catch {
    return null;
  }
}

/**
 * Requires Bearer token authentication for `/api/*` and protected `/whatsapp/*` routes.
 * Supports static API token (timing-safe comparison) or HS256 signed JWT.
 * Fails closed (503) if no authentication secret is configured.
 */
export function requireBearerAuth(
  req: RawBodyRequest,
  res: Response,
  next: NextFunction
): void {
  const staticToken =
    process.env.CORE_ENGINE_API_TOKEN ||
    process.env.INTERNAL_API_TOKEN ||
    process.env.API_AUTH_TOKEN;
  const jwtSecret = process.env.CORE_ENGINE_JWT_SECRET || process.env.APP_SECRET;

  if (!staticToken && !jwtSecret) {
    res.status(503).json({
      success: false,
      error: 'Core engine authentication secret is not configured',
    });
    return;
  }

  const authHeader = req.header('authorization');
  if (!authHeader) {
    res.status(401).json({ success: false, error: 'Unauthorized' });
    return;
  }

  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    res.status(401).json({ success: false, error: 'Unauthorized' });
    return;
  }

  const token = match[1].trim();
  if (!token) {
    res.status(401).json({ success: false, error: 'Unauthorized' });
    return;
  }

  if (staticToken && timingSafeEqualStrings(token, staticToken)) {
    req.authPrincipal = { sub: 'service-token' };
    next();
    return;
  }

  if (jwtSecret) {
    const claims = verifyHs256Jwt(token, jwtSecret);
    if (claims) {
      req.authPrincipal = claims;
      next();
      return;
    }
  }

  res.status(401).json({ success: false, error: 'Unauthorized: invalid token' });
}

function parseBecknAuthHeader(header: string): Record<string, string> | null {
  const trimmed = header.trim();
  if (!trimmed.toLowerCase().startsWith('signature ')) {
    return null;
  }
  const rest = trimmed.slice('signature '.length);
  const params: Record<string, string> = {};
  const regex = /([a-zA-Z0-9_]+)="([^"]*)"/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(rest)) !== null) {
    params[match[1]] = match[2];
  }
  return Object.keys(params).length > 0 ? params : null;
}

/**
 * Verifies ONDC Beckn protocol request signatures.
 * Supports:
 * 1. Beckn `Authorization: Signature ...` (Ed25519 with BECKN_PUBLIC_KEY or HMAC-SHA256 with ONDC_SIGNING_SECRET)
 * 2. `X-ONDC-Signature: sha256=<hex>` HMAC-SHA256 with ONDC_SIGNING_SECRET / ONDC_WEBHOOK_SECRET
 * Fails closed (503) if no ONDC signing secret or public key is configured.
 */
export function verifyBecknSignature(
  req: RawBodyRequest,
  res: Response,
  next: NextFunction
): void {
  const signingSecret = process.env.ONDC_SIGNING_SECRET || process.env.ONDC_WEBHOOK_SECRET;
  const becknPublicKey = process.env.BECKN_PUBLIC_KEY;

  if (!signingSecret && !becknPublicKey) {
    res.status(503).json({
      success: false,
      error: 'ONDC Beckn signature verification is not configured',
    });
    return;
  }

  const rawBody = getRawBodyBuffer(req);

  // Path 1: Direct HMAC header X-ONDC-Signature
  const ondcHmacHeader = req.header('x-ondc-signature');
  if (ondcHmacHeader && signingSecret) {
    if (verifyHmacSha256Signature(rawBody, ondcHmacHeader, signingSecret)) {
      next();
      return;
    }
    res.status(401).json({ success: false, error: 'Unauthorized: invalid ONDC signature' });
    return;
  }

  // Path 2: Beckn Authorization / X-Gateway-Authorization Signature header
  const authHeader = req.header('authorization') || req.header('x-gateway-authorization');
  if (!authHeader) {
    res.status(401).json({ success: false, error: 'Unauthorized: missing Beckn signature' });
    return;
  }

  const params = parseBecknAuthHeader(authHeader);
  if (!params || !params.signature || !params.created || !params.expires) {
    res.status(401).json({ success: false, error: 'Unauthorized: malformed Beckn signature header' });
    return;
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const expiresSec = Number(params.expires);
  if (!Number.isFinite(expiresSec) || expiresSec < nowSec) {
    res.status(401).json({ success: false, error: 'Unauthorized: expired Beckn signature' });
    return;
  }

  const digest = crypto.createHash('blake2b512').update(rawBody).digest('base64');
  const signingString = `(created): ${params.created}\n(expires): ${params.expires}\ndigest: BLAKE-512=${digest}`;

  if (becknPublicKey && (!params.algorithm || params.algorithm.toLowerCase() === 'ed25519')) {
    try {
      const publicKeyObj = becknPublicKey.includes('BEGIN PUBLIC KEY')
        ? crypto.createPublicKey(becknPublicKey)
        : crypto.createPublicKey({
            key: Buffer.concat([
              Buffer.from('302a300506032b6570032100', 'hex'),
              Buffer.from(becknPublicKey, 'base64'),
            ]),
            format: 'der',
            type: 'spki',
          });
      const valid = crypto.verify(
        null,
        Buffer.from(signingString, 'utf8'),
        publicKeyObj,
        Buffer.from(params.signature, 'base64')
      );
      if (valid) {
        next();
        return;
      }
    } catch {
      // fall through to 401
    }
  }

  if (signingSecret) {
    const expectedHmac = crypto
      .createHmac('sha256', signingSecret)
      .update(signingString)
      .digest('base64');
    if (timingSafeEqualStrings(params.signature, expectedHmac)) {
      next();
      return;
    }
  }

  res.status(401).json({ success: false, error: 'Unauthorized: invalid Beckn signature' });
}
