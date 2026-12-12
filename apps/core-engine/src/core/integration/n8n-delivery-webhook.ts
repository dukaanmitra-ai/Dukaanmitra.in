import crypto from 'crypto';
import axios from 'axios';

export const DELIVERY_OPS_SCHEMA_VERSION = '1.0.0';

export interface OndcDeliveryWebhookInput {
  shopId: string;
  orderId: string;
  action: 'confirm' | 'status';
  orderState: string;
  transactionId?: string;
  fulfillmentState?: string;
  amount?: string;
}

export interface DeliveryOpsWebhookPayload {
  schema_version: string;
  event_type: 'delivery_ops.status_changed';
  source: 'ondc';
  shop_id: string;
  order_id: string;
  raw_status: string;
  delivery_status: string;
  metadata: Record<string, unknown>;
  emitted_at: string;
}

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>).sort();
    return `{${keys
      .map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

export function signDeliveryWebhookPayload(payload: DeliveryOpsWebhookPayload, secret: string): string {
  const canonical = canonicalJson(payload);
  const digest = crypto.createHmac('sha256', secret).update(canonical, 'utf8').digest('hex');
  return `sha256=${digest}`;
}

export function buildOndcDeliveryWebhookPayload(input: OndcDeliveryWebhookInput): DeliveryOpsWebhookPayload {
  const rawStatus =
    input.action === 'confirm' ? 'order_confirmed' : 'order_status_updated';
  return {
    schema_version: DELIVERY_OPS_SCHEMA_VERSION,
    event_type: 'delivery_ops.status_changed',
    source: 'ondc',
    shop_id: input.shopId,
    order_id: input.orderId,
    raw_status: rawStatus,
    delivery_status: 'ONDC Synced',
    metadata: {
      ondc_action: input.action,
      order_state: input.orderState,
      fulfillment_state: input.fulfillmentState || null,
      transaction_id: input.transactionId || null,
      amount: input.amount || null,
    },
    emitted_at: new Date().toISOString(),
  };
}

export interface EmitWebhookOptions {
  webhookUrl?: string;
  webhookSecret?: string;
  timeoutMs?: number;
  maxRetries?: number;
  retryDelayMs?: number;
  postFn?: (url: string, body: string, headers: Record<string, string>, timeoutMs: number) => Promise<{ status: number }>;
}

/**
 * Emits an HMAC-SHA256 signed ONDC delivery status event to n8n asynchronously
 * with bounded retries. Never throws so ONDC HTTP responses are never blocked.
 */
export function emitOndcDeliveryWebhook(
  input: OndcDeliveryWebhookInput,
  options: EmitWebhookOptions = {}
): Promise<boolean> {
  const targetUrl = (
    options.webhookUrl ??
    process.env.N8N_DELIVERY_OPS_WEBHOOK_URL ??
    process.env.N8N_ONDC_WEBHOOK_URL ??
    ''
  ).trim();

  if (!targetUrl) {
    return Promise.resolve(false);
  }

  const secret = (
    options.webhookSecret ??
    process.env.N8N_DELIVERY_OPS_WEBHOOK_SECRET ??
    process.env.N8N_WEBHOOK_SECRET ??
    ''
  ).trim();

  if (!secret) {
    console.warn(`[ONDC->n8n] Skipping delivery webhook for order ${input.orderId}: webhook secret not configured`);
    return Promise.resolve(false);
  }

  const payload = buildOndcDeliveryWebhookPayload(input);
  const body = canonicalJson(payload);
  const signature = signDeliveryWebhookPayload(payload, secret);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-DukaanMitra-Signature': signature,
    'X-DukaanMitra-Shop-Id': input.shopId,
    'X-DukaanMitra-Event': payload.event_type,
    'X-DukaanMitra-Schema-Version': DELIVERY_OPS_SCHEMA_VERSION,
  };

  const timeoutMs = options.timeoutMs ?? 3000;
  const maxRetries = options.maxRetries ?? 2;
  const retryDelayMs = options.retryDelayMs ?? 250;
  const postFn =
    options.postFn ??
    (async (url: string, rawBody: string, reqHeaders: Record<string, string>, timeout: number) => {
      const response = await axios.post(url, rawBody, {
        headers: reqHeaders,
        timeout,
        validateStatus: () => true,
      });
      return { status: response.status };
    });

  return (async () => {
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        const res = await postFn(targetUrl, body, headers, timeoutMs);
        if (res.status >= 200 && res.status < 300) {
          return true;
        }
        console.warn(
          `[ONDC->n8n] Webhook returned HTTP ${res.status} for order ${input.orderId} (attempt ${attempt + 1}/${maxRetries + 1})`
        );
      } catch (err: any) {
        console.warn(
          `[ONDC->n8n] Webhook failed for order ${input.orderId} (attempt ${attempt + 1}/${maxRetries + 1}): ${err?.message || err}`
        );
      }
      if (attempt < maxRetries && retryDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs * Math.pow(2, attempt)));
      }
    }
    return false;
  })();
}
