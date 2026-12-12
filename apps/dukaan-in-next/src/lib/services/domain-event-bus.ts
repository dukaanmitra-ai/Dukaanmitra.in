/**
 * DomainEventBus: Forwards domain events to core-engine `/integration/events`,
 * which persists them in PostgreSQL and dispatches workflow triggers to n8n.
 */

export type DomainEvent =
  | 'ledger.entry.created'
  | 'shop.status.updated'
  | 'auth.role.updated'
  | 'customer.created';

export interface EventEnvelope {
  eventId: string;
  timestamp: number;
  correlationId: string;
  sourceModule: string;
  payload: any;
}

type Callback = (envelope: EventEnvelope) => void;

const DOMAIN_EVENT_MAP: Record<DomainEvent, string> = {
  'ledger.entry.created': 'KHATA_PARSED',
  'shop.status.updated': 'MERCHANT_ONBOARDING_HANDOFF',
  'auth.role.updated': 'APPROVAL_RESOLVED',
  'customer.created': 'CUSTOMER_UPDATED',
};

function generateId(): string {
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.randomUUID) {
    return globalThis.crypto.randomUUID();
  }
  return `evt_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

class DomainEventBus {
  private static instance: DomainEventBus;
  private listeners: Map<DomainEvent, Callback[]> = new Map();

  private constructor() {}

  static getInstance() {
    if (!DomainEventBus.instance) {
      DomainEventBus.instance = new DomainEventBus();
    }
    return DomainEventBus.instance;
  }

  on(event: DomainEvent, callback: Callback) {
    if (!this.listeners.has(event)) {
      this.listeners.set(event, []);
    }
    this.listeners.get(event)?.push(callback);
  }

  async emit(
    event: DomainEvent,
    sourceModule: string,
    payload: any,
    correlationId: string = generateId()
  ) {
    const envelope: EventEnvelope = {
      eventId: generateId(),
      timestamp: Date.now(),
      correlationId,
      sourceModule,
      payload,
    };

    this.listeners.get(event)?.forEach((cb) => cb(envelope));

    const baseUrl = (
      process.env.CORE_ENGINE_URL ||
      process.env.NEXT_PUBLIC_API_URL ||
      'http://localhost:3000'
    ).replace(/\/+$/, '');

    const serviceToken =
      process.env.CORE_ENGINE_SERVICE_TOKEN ||
      process.env.INTEGRATION_SERVICE_TOKEN ||
      '';

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Idempotency-Key': `domain:${event}:${correlationId}`,
      'X-Actor-Id': payload?.actorId || 'dukaan-in-next',
      'X-Actor-Role': payload?.actorRole || 'finance',
    };
    if (serviceToken) {
      headers['X-Service-Token'] = serviceToken;
    }

    try {
      await fetch(`${baseUrl}/integration/events`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          type: DOMAIN_EVENT_MAP[event] || 'KHATA_PARSED',
          source: 'APP',
          idempotencyKey: `domain:${event}:${correlationId}`,
          payload: {
            ...(typeof payload === 'object' && payload !== null ? payload : { value: payload }),
            domainEvent: event,
          },
          metadata: {
            correlationId,
            sourceModule,
            envelopeEventId: envelope.eventId,
          },
        }),
      });
    } catch (err) {
      console.error(`[DomainEventBus] Failed to forward ${event} to core-engine:`, err);
    }
  }
}

export const eventBus = DomainEventBus.getInstance();
