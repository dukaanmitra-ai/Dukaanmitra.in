// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import crypto from 'crypto';
import http from 'http';
import { createApp, PLAN_DETAILS, signBearerToken, OrderRecord } from '../../server';

const AUTH_SECRET = 'mitra-os-web-test-secret-0123456789';
const RAZORPAY_KEY_ID = 'rzp_test_key_123';
const RAZORPAY_KEY_SECRET = 'rzp_test_secret_456';

interface HttpResult {
  status: number;
  body: any;
}

function sendJson(
  port: number,
  method: string,
  path: string,
  options?: { token?: string; body?: unknown }
): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const payload = options?.body !== undefined ? JSON.stringify(options.body) : undefined;
    const headers: Record<string, string> = {};
    if (options?.token) {
      headers['Authorization'] = `Bearer ${options.token}`;
    }
    if (payload !== undefined) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload).toString();
    }
    const req = http.request({ hostname: '127.0.0.1', port, path, method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let parsed: any = text;
        try {
          parsed = JSON.parse(text);
        } catch {
          // non-JSON
        }
        resolve({ status: res.statusCode ?? 0, body: parsed });
      });
    });
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

describe('mitra-os-web payment routes auth and validation', () => {
  let server: http.Server;
  let port: number;
  let orderStore: Map<string, OrderRecord>;
  let createdOrders: Array<{ amount: number; currency: string; receipt: string }>;
  const origKeyId = process.env.RAZORPAY_KEY_ID;
  const origKeySecret = process.env.RAZORPAY_KEY_SECRET;

  beforeEach(async () => {
    process.env.RAZORPAY_KEY_ID = RAZORPAY_KEY_ID;
    process.env.RAZORPAY_KEY_SECRET = RAZORPAY_KEY_SECRET;
    orderStore = new Map();
    createdOrders = [];
    let counter = 1;

    const app = createApp({
      authSecret: AUTH_SECRET,
      orderStore,
      razorpayFactory: () => ({
        orders: {
          create: async (opts) => {
            createdOrders.push({ amount: opts.amount, currency: opts.currency, receipt: opts.receipt });
            return {
              id: `order_test_${counter++}`,
              amount: opts.amount,
              currency: opts.currency,
            };
          },
        },
      }),
    });

    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind server');
    port = addr.port;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (origKeyId === undefined) delete process.env.RAZORPAY_KEY_ID;
    else process.env.RAZORPAY_KEY_ID = origKeyId;
    if (origKeySecret === undefined) delete process.env.RAZORPAY_KEY_SECRET;
    else process.env.RAZORPAY_KEY_SECRET = origKeySecret;
  });

  it('rejects missing, malformed, and expired tokens with 401', async () => {
    const expired = signBearerToken(
      { sub: 'user-1', exp: Math.floor(Date.now() / 1000) - 30 },
      AUTH_SECRET
    );

    for (const token of [undefined, 'bad-token', expired]) {
      const resCreate = await sendJson(port, 'POST', '/api/create-order', {
        token,
        body: { plan: 'basic' },
      });
      expect(resCreate.status).toBe(401);

      const resVerify = await sendJson(port, 'POST', '/api/verify-payment', {
        token,
        body: {
          razorpay_order_id: 'order_1',
          razorpay_payment_id: 'pay_1',
          razorpay_signature: 'sig',
        },
      });
      expect(resVerify.status).toBe(401);
    }
  });

  it('ignores client-supplied amount and enforces server-side PLAN_DETAILS pricing', async () => {
    const token = signBearerToken({ sub: 'user-1' }, AUTH_SECRET);

    const res = await sendJson(port, 'POST', '/api/create-order', {
      token,
      body: { plan: 'pro', amount: 1 }, // client tries to spoof ₹1
    });

    expect(res.status).toBe(200);
    expect(createdOrders).toHaveLength(1);
    expect(createdOrders[0].amount).toBe(PLAN_DETAILS.pro.amount * 100);
    expect(res.body.amount).toBe(PLAN_DETAILS.pro.amount * 100);
    expect(orderStore.get(res.body.order_id)?.userId).toBe('user-1');
  });

  it('rejects invalid plan with 400 and fails closed with 500 if Razorpay secrets are missing', async () => {
    const token = signBearerToken({ sub: 'user-1' }, AUTH_SECRET);

    const invalidPlan = await sendJson(port, 'POST', '/api/create-order', {
      token,
      body: { plan: 'enterprise-free' },
    });
    expect(invalidPlan.status).toBe(400);

    delete process.env.RAZORPAY_KEY_SECRET;
    const missingSecret = await sendJson(port, 'POST', '/api/create-order', {
      token,
      body: { plan: 'basic' },
    });
    expect(missingSecret.status).toBe(500);
  });

  it('enforces order ownership (403) and HMAC signature verification on /api/verify-payment', async () => {
    const tokenA = signBearerToken({ sub: 'user-a' }, AUTH_SECRET);
    const tokenB = signBearerToken({ sub: 'user-b' }, AUTH_SECRET);

    const orderRes = await sendJson(port, 'POST', '/api/create-order', {
      token: tokenA,
      body: { plan: 'basic' },
    });
    expect(orderRes.status).toBe(200);
    const orderId = orderRes.body.order_id as string;
    const paymentId = 'pay_valid_123';
    const validSig = crypto
      .createHmac('sha256', RAZORPAY_KEY_SECRET)
      .update(`${orderId}|${paymentId}`)
      .digest('hex');

    // Cross-user attempt must return 403 even with valid signature
    const crossUser = await sendJson(port, 'POST', '/api/verify-payment', {
      token: tokenB,
      body: {
        razorpay_order_id: orderId,
        razorpay_payment_id: paymentId,
        razorpay_signature: validSig,
      },
    });
    expect(crossUser.status).toBe(403);

    // Invalid signature by owner must return 400
    const badSig = await sendJson(port, 'POST', '/api/verify-payment', {
      token: tokenA,
      body: {
        razorpay_order_id: orderId,
        razorpay_payment_id: paymentId,
        razorpay_signature: '0'.repeat(64),
      },
    });
    expect(badSig.status).toBe(400);

    // Valid signature by owner succeeds with 200
    const okRes = await sendJson(port, 'POST', '/api/verify-payment', {
      token: tokenA,
      body: {
        razorpay_order_id: orderId,
        razorpay_payment_id: paymentId,
        razorpay_signature: validSig,
      },
    });
    expect(okRes.status).toBe(200);
    expect(okRes.body.success).toBe(true);
    expect(orderStore.get(orderId)?.verified).toBe(true);
  });
});
