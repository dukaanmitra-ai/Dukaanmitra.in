import crypto from 'crypto';

export type ActorRole =
  | 'super_admin'
  | 'sales_rep'
  | 'delivery_lead'
  | 'finance'
  | 'client';

export interface ServerEventActor {
  id: string;
  role: string;
}

export interface ServerEventPayload {
  type:
    | 'KHATA_PARSED'
    | 'MERCHANT_ONBOARDING_HANDOFF'
    | 'DELIVERY_STATUS_UPDATED'
    | 'MRR_REPORT_SCHEDULED'
    | 'APPROVAL_REQUIRED'
    | 'APPROVAL_RESOLVED'
    | 'STORE_ONBOARDED'
    | 'SALE_ADD';
  source?: 'APP' | 'WHATSAPP' | 'POS' | 'VOICE' | 'SYSTEM';
  idempotencyKey: string;
  payload: Record<string, any>;
  metadata?: Record<string, any>;
  actor: ServerEventActor;
}

export interface PublishResult {
  success: boolean;
  status: number;
  eventId?: string;
  duplicate?: boolean;
  outboxId?: string;
  approvalCheckpointId?: string;
  error?: string;
}

export interface ServerEventPublisherOptions {
  coreEngineUrl?: string;
  serviceToken?: string;
  hmacSecret?: string;
  fetchImpl?: typeof fetch;
}

const VALID_ROLES = new Set<ActorRole>([
  'super_admin',
  'sales_rep',
  'delivery_lead',
  'finance',
  'client',
]);

function normalizeActorRole(role: string): ActorRole {
  if (VALID_ROLES.has(role as ActorRole)) {
    return role as ActorRole;
  }
  // Map internal system ledger calls to finance role when invoked by trusted server services
  if (role === 'system') {
    return 'finance';
  }
  return 'client';
}

export function signEventPayload(rawBody: string, secret: string): string {
  const digest = crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
  return `sha256=${digest}`;
}

/**
 * Server-side event publisher that replaces the client-only DomainEventBus
 * for server modules (LedgerService, AuthService, etc.), forwarding signed
 * events to core-engine's `/integrations/events` endpoint.
 */
export async function publishServerEvent(
  input: ServerEventPayload,
  options: ServerEventPublisherOptions = {}
): Promise<PublishResult> {
  const baseUrl = (
    options.coreEngineUrl ||
    process.env.CORE_ENGINE_URL ||
    process.env.NEXT_PUBLIC_API_URL ||
    'http://localhost:3000'
  ).replace(/\/+$/, '');

  const serviceToken =
    options.serviceToken ||
    process.env.CORE_ENGINE_SERVICE_TOKEN ||
    process.env.INTEGRATION_SERVICE_TOKEN ||
    '';

  const hmacSecret =
    options.hmacSecret ||
    process.env.CORE_ENGINE_HMAC_SECRET ||
    process.env.INTEGRATION_HMAC_SECRET ||
    '';

  const actorRole = normalizeActorRole(input.actor.role);
  const bodyObj = {
    type: input.type,
    source: input.source || 'APP',
    idempotencyKey: input.idempotencyKey,
    payload: input.payload,
    metadata: {
      ...(input.metadata || {}),
      publishedAt: new Date().toISOString(),
      publisher: 'dukaan-in-next',
    },
    actor: {
      id: input.actor.id,
      role: actorRole,
    },
  };

  const rawBody = JSON.stringify(bodyObj);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Idempotency-Key': input.idempotencyKey,
    'X-Actor-Id': input.actor.id,
    'X-Actor-Role': actorRole,
  };

  if (serviceToken) {
    headers['X-Service-Token'] = serviceToken;
  }
  if (hmacSecret) {
    headers['X-DukaanMitra-Signature'] = signEventPayload(rawBody, hmacSecret);
  }

  const fetchFn = options.fetchImpl || globalThis.fetch;

  try {
    const response = await fetchFn(`${baseUrl}/integrations/events`, {
      method: 'POST',
      headers,
      body: rawBody,
    });

    const json = (await response.json().catch(() => ({}))) as Record<string, any>;
    return {
      success: response.ok && Boolean(json.success),
      status: response.status,
      eventId: json.eventId,
      duplicate: json.duplicate,
      outboxId: json.outboxId,
      approvalCheckpointId: json.approvalCheckpointId,
      error: json.error,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to reach core-engine';
    console.error('[ServerEventPublisher] Failed to publish event:', message);
    return {
      success: false,
      status: 0,
      error: message,
    };
  }
}
