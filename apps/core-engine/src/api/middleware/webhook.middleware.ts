import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { verifyHmacSha256Hex } from './auth.middleware';

// ASN.1 SPKI DER prefix for raw 32-byte Ed25519 public keys
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

/**
 * Middleware to verify Meta WhatsApp Cloud API `X-Hub-Signature-256` HMAC-SHA256
 * over exact raw request body bytes. Fails closed when `WHATSAPP_APP_SECRET` is unset.
 */
export function verifyMetaWhatsAppSignature(secretOverride?: string | (() => string)) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const secret = (
      typeof secretOverride === 'function'
        ? secretOverride()
        : (secretOverride ?? process.env.WHATSAPP_APP_SECRET ?? '')
    ).trim();

    if (!secret) {
      res.status(401).json({ error: 'WhatsApp webhook secret is not configured' });
      return;
    }

    if (!req.rawBody || !Buffer.isBuffer(req.rawBody)) {
      res.status(401).json({ error: 'Missing raw request body for signature verification' });
      return;
    }

    const signatureHeader = req.header('x-hub-signature-256');
    if (!signatureHeader || !signatureHeader.startsWith('sha256=')) {
      res.status(401).json({ error: 'Missing or malformed X-Hub-Signature-256 header' });
      return;
    }

    const providedHex = signatureHeader.slice('sha256='.length).trim();
    if (!verifyHmacSha256Hex(req.rawBody, secret, providedHex)) {
      res.status(401).json({ error: 'Invalid WhatsApp webhook signature' });
      return;
    }

    next();
  };
}

/**
 * Middleware to verify OpenWA gateway webhook HMAC-SHA256 signature over exact raw body bytes.
 * Accepts `X-OpenWA-Signature-256`, `X-OpenWA-Signature`, `X-Webhook-Signature`, or `X-Hub-Signature-256` (`sha256=<hex>` or `<hex>`).
 * Fails closed when `OPENWA_WEBHOOK_SECRET` is unset or empty.
 */
export function verifyOpenWaSignature(secretOverride?: string | (() => string)) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const secret = (
      typeof secretOverride === 'function'
        ? secretOverride()
        : (secretOverride ?? process.env.OPENWA_WEBHOOK_SECRET ?? '')
    ).trim();

    if (!secret) {
      res.status(401).json({ error: 'OpenWA webhook secret is not configured' });
      return;
    }

    if (!req.rawBody || !Buffer.isBuffer(req.rawBody)) {
      res.status(401).json({ error: 'Missing raw request body for signature verification' });
      return;
    }

    const signatureHeader =
      req.header('x-openwa-signature-256') ||
      req.header('x-openwa-signature') ||
      req.header('x-webhook-signature') ||
      req.header('x-hub-signature-256');
    if (!signatureHeader) {
      res.status(401).json({ error: 'Missing OpenWA webhook signature header' });
      return;
    }

    const trimmed = signatureHeader.trim();
    const providedHex = trimmed.startsWith('sha256=') ? trimmed.slice('sha256='.length).trim() : trimmed;
    if (!verifyHmacSha256Hex(req.rawBody, secret, providedHex)) {
      res.status(401).json({ error: 'Invalid OpenWA webhook signature' });
      return;
    }

    next();
  };
}

export interface BecknAuthParams {
  keyId: string;
  algorithm: string;
  created: number;
  expires: number;
  headers: string;
  signature: string;
}

/**
 * Parse a Beckn/ONDC `Authorization: Signature ...` header.
 */
export function parseBecknAuthorizationHeader(header: string): BecknAuthParams | null {
  if (!header || !header.startsWith('Signature ')) {
    return null;
  }

  const paramStr = header.slice('Signature '.length).trim();
  const params: Record<string, string> = {};
  const regex = /([a-zA-Z0-9_-]+)="([^"]*)"/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(paramStr)) !== null) {
    params[match[1]] = match[2];
  }

  const created = Number(params.created);
  const expires = Number(params.expires);
  if (
    !params.keyId ||
    !params.algorithm ||
    !params.headers ||
    !params.signature ||
    !Number.isInteger(created) ||
    !Number.isInteger(expires)
  ) {
    return null;
  }

  return {
    keyId: params.keyId,
    algorithm: params.algorithm,
    created,
    expires,
    headers: params.headers,
    signature: params.signature,
  };
}

/**
 * Compute the Beckn v1.2 canonical signing string over exact raw request bytes
 * using BLAKE-512 (`blake2b512`).
 */
export function buildBecknSigningString(rawBody: Buffer, created: number, expires: number): string {
  const digest = crypto.createHash('blake2b512').update(rawBody).digest('base64');
  return `(created): ${created}\n(expires): ${expires}\ndigest: BLAKE-512=${digest}`;
}

/**
 * Sign a Beckn/ONDC request body with an Ed25519 private key (for tests & outbound signing).
 */
export function signBecknRequest(
  rawBody: Buffer,
  privateKey: crypto.KeyLike,
  options: { keyId: string; created?: number; expires?: number }
): string {
  const created = options.created ?? Math.floor(Date.now() / 1000);
  const expires = options.expires ?? created + 300;
  const signingString = buildBecknSigningString(rawBody, created, expires);
  const signature = crypto
    .sign(null, Buffer.from(signingString, 'utf8'), privateKey)
    .toString('base64');

  return `Signature keyId="${options.keyId}",algorithm="ed25519",created="${created}",expires="${expires}",headers="(created) (expires) digest",signature="${signature}"`;
}

function parseEd25519PublicKey(keyMaterial: string): crypto.KeyObject | null {
  const trimmed = keyMaterial.trim();
  if (!trimmed) return null;

  try {
    if (trimmed.includes('BEGIN PUBLIC KEY')) {
      return crypto.createPublicKey(trimmed);
    }
    const raw = Buffer.from(trimmed, 'base64');
    if (raw.length === 32) {
      return crypto.createPublicKey({
        key: Buffer.concat([ED25519_SPKI_PREFIX, raw]),
        format: 'der',
        type: 'spki',
      });
    }
    return crypto.createPublicKey({
      key: raw,
      format: 'der',
      type: 'spki',
    });
  } catch {
    return null;
  }
}

function resolveConfiguredOndcPublicKey(keyId: string): string | null {
  const keysJson = process.env.ONDC_PUBLIC_KEYS_JSON;
  if (keysJson && keysJson.trim()) {
    try {
      const keyMap = JSON.parse(keysJson) as Record<string, string>;
      const [subscriberId, uniqueKeyId] = keyId.split('|');
      const candidates = [
        keyId,
        subscriberId && uniqueKeyId ? `${subscriberId}|${uniqueKeyId}` : '',
        subscriberId || '',
      ].filter(Boolean);
      for (const candidate of candidates) {
        if (typeof keyMap[candidate] === 'string' && keyMap[candidate].trim()) {
          return keyMap[candidate];
        }
      }
    } catch {
      return null;
    }
  }

  const singleKey = process.env.ONDC_SIGNING_PUBLIC_KEY;
  if (singleKey && singleKey.trim()) {
    return singleKey;
  }

  return null;
}

export interface BecknVerifyOptions {
  resolvePublicKey?: (keyId: string) => Promise<string | null> | string | null;
  clockSkewSeconds?: number;
}

/**
 * Middleware to verify ONDC Beckn Ed25519 `Authorization` header signatures
 * over exact raw request body bytes. Fails closed with HTTP 401 when missing,
 * expired, invalid, or when no subscriber public key is configured.
 */
export function verifyBecknSignature(options: BecknVerifyOptions = {}) {
  const clockSkew = options.clockSkewSeconds ?? 60;

  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (!req.rawBody || !Buffer.isBuffer(req.rawBody)) {
      res.status(401).json({ error: 'Missing raw request body for Beckn signature verification' });
      return;
    }

    const authHeader = req.header('authorization');
    if (!authHeader) {
      res.status(401).json({ error: 'Missing Beckn Authorization header' });
      return;
    }

    const parsed = parseBecknAuthorizationHeader(authHeader);
    if (!parsed) {
      res.status(401).json({ error: 'Malformed Beckn Authorization header' });
      return;
    }

    if (parsed.algorithm.toLowerCase() !== 'ed25519') {
      res.status(401).json({ error: 'Unsupported Beckn signing algorithm' });
      return;
    }

    if (parsed.headers !== '(created) (expires) digest') {
      res.status(401).json({ error: 'Invalid Beckn signed headers specification' });
      return;
    }

    const keyParts = parsed.keyId.split('|');
    if (keyParts.length !== 3 || !keyParts[0] || !keyParts[1] || keyParts[2].toLowerCase() !== 'ed25519') {
      res.status(401).json({ error: 'Invalid Beckn keyId format' });
      return;
    }

    const now = Math.floor(Date.now() / 1000);
    if (parsed.expires <= parsed.created || parsed.created > now + clockSkew || parsed.expires < now - clockSkew) {
      res.status(401).json({ error: 'Expired or invalid Beckn signature timestamps' });
      return;
    }

    const keyMaterial = options.resolvePublicKey
      ? await options.resolvePublicKey(parsed.keyId)
      : resolveConfiguredOndcPublicKey(parsed.keyId);

    if (!keyMaterial) {
      res.status(401).json({ error: 'Unknown or unconfigured ONDC subscriber public key' });
      return;
    }

    const publicKey = parseEd25519PublicKey(keyMaterial);
    if (!publicKey) {
      res.status(401).json({ error: 'Invalid ONDC subscriber public key material' });
      return;
    }

    const signingString = buildBecknSigningString(req.rawBody, parsed.created, parsed.expires);
    let sigBuf: Buffer;
    try {
      sigBuf = Buffer.from(parsed.signature, 'base64');
    } catch {
      res.status(401).json({ error: 'Malformed Beckn signature encoding' });
      return;
    }

    let valid = false;
    try {
      valid = crypto.verify(null, Buffer.from(signingString, 'utf8'), publicKey, sigBuf);
    } catch {
      valid = false;
    }

    if (!valid) {
      res.status(401).json({ error: 'Invalid Beckn Ed25519 signature' });
      return;
    }

    next();
  };
}
