/**
 * Unified Python Groq Copilot HTTP Client for dukaan-in-next.
 * Routes all text copilot requests to `apps/ai-services` `/api/v1/ai/*` endpoints
 * with a strict 15-second timeout and zero client-side API key exposure.
 */

const AI_SERVICE_URL = (
  process.env.AI_SERVICE_URL ||
  process.env.NEXT_PUBLIC_AI_SERVICE_URL ||
  'http://127.0.0.1:8000'
).replace(/\/+$/, '');

const AI_TIMEOUT_MS = 15_000;

export interface UnifiedCommandResponse {
  type: string;
  message: string;
  proposal_id?: string;
  requires_approval?: boolean;
  proposal?: {
    id: string;
    customer_name?: string;
    entry_type?: 'debit' | 'credit';
    amount?: number;
    current_balance?: number;
    new_balance?: number;
    expires_at?: string;
  };
  data?: Record<string, unknown>;
  provider?: string;
  fallback_used?: boolean;
}

export async function invokeUnifiedCopilotCommand(params: {
  message: string;
  shopId?: string;
  locale?: string;
  channel?: string;
  authorization?: string | null;
}): Promise<UnifiedCommandResponse> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), AI_TIMEOUT_MS);

  const authHeader =
    params.authorization ||
    (process.env.AI_SERVICE_TOKEN ? `Bearer ${process.env.AI_SERVICE_TOKEN}` : undefined);

  try {
    const res = await fetch(`${AI_SERVICE_URL}/api/v1/ai/command`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(authHeader ? { Authorization: authHeader } : {}),
      },
      body: JSON.stringify({
        message: params.message,
        shopId: params.shopId,
        locale: params.locale || 'hi-IN',
        channel: params.channel || 'dukaan-in-next',
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`Unified AI service returned HTTP ${res.status}: ${detail}`);
    }

    return (await res.json()) as UnifiedCommandResponse;
  } finally {
    clearTimeout(timeout);
  }
}

export async function invokeUnifiedCopilotGenerate(params: {
  prompt: string;
  systemInstruction?: string;
  shopId?: string;
  channel?: string;
  authorization?: string | null;
}): Promise<{ text: string; provider?: string }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), AI_TIMEOUT_MS);

  const authHeader =
    params.authorization ||
    (process.env.AI_SERVICE_TOKEN ? `Bearer ${process.env.AI_SERVICE_TOKEN}` : undefined);

  try {
    const res = await fetch(`${AI_SERVICE_URL}/api/v1/ai/copilot/generate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(authHeader ? { Authorization: authHeader } : {}),
      },
      body: JSON.stringify({
        prompt: params.prompt,
        systemInstruction: params.systemInstruction,
        shopId: params.shopId,
        channel: params.channel || 'dukaan-in-next',
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      throw new Error(`Unified AI service returned HTTP ${res.status}`);
    }

    return (await res.json()) as { text: string; provider?: string };
  } finally {
    clearTimeout(timeout);
  }
}
