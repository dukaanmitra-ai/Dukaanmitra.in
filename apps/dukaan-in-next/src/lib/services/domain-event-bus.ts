/**
 * DomainEventBus: Forwards domain events to core-engine `/integration/events`,
 * which persists them in PostgreSQL and dispatches workflow triggers to n8n.
 */

import {
  advanceGuardContext,
  createGuardContext,
  evaluateGuard,
  generateCorrelationId,
  logGuardAudit,
  type ExecutionGuardContext,
  type GuardDecision,
} from '@dukaanmitra/workflow-guard';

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
  guardContext?: ExecutionGuardContext;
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
  private activeContextStack: ExecutionGuardContext[] = [];
  private failedEvents: Array<{ event: DomainEvent; reason: string; correlationId: string; timestamp: number }> = [];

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

  clearListeners(event?: DomainEvent) {
    if (event) {
      this.listeners.delete(event);
    } else {
      this.listeners.clear();
    }
  }

  getFailedEvents() {
    return [...this.failedEvents];
  }

  private forwardToCoreEngine(
    event: DomainEvent,
    sourceModule: string,
    payload: any,
    envelope: EventEnvelope,
  ): void {
    if (typeof fetch !== 'function') {
      return;
    }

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
      'Idempotency-Key': `domain:${event}:${envelope.correlationId}`,
      'X-Actor-Id': payload?.actorId || 'dukaan-in-next',
      'X-Actor-Role': payload?.actorRole || 'finance',
    };
    if (serviceToken) {
      headers['X-Service-Token'] = serviceToken;
    }

    void fetch(`${baseUrl}/integration/events`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        type: DOMAIN_EVENT_MAP[event] || 'KHATA_PARSED',
        source: 'APP',
        idempotencyKey: `domain:${event}:${envelope.correlationId}`,
        payload: {
          ...(typeof payload === 'object' && payload !== null ? payload : { value: payload }),
          domainEvent: event,
        },
        metadata: {
          correlationId: envelope.correlationId,
          sourceModule,
          envelopeEventId: envelope.eventId,
          guardContext: envelope.guardContext,
        },
      }),
    }).catch((err) => {
      console.error(`[DomainEventBus] Failed to forward ${event} to core-engine:`, err);
    });
  }

  emit(
    event: DomainEvent,
    sourceModule: string,
    payload: any,
    correlationId?: string,
    parentGuardContext?: Partial<ExecutionGuardContext>,
  ): GuardDecision {
    const activeParent =
      parentGuardContext ??
      (this.activeContextStack.length > 0
        ? this.activeContextStack[this.activeContextStack.length - 1]
        : undefined);

    const guardCtx = createGuardContext(
      {
        ...activeParent,
        correlationId:
          activeParent?.correlationId ?? correlationId ?? generateCorrelationId(),
      },
      { mode: 'event' },
    );

    const nodeSignature = `domain_event:${event}:${sourceModule}`;
    const decision = evaluateGuard(guardCtx, nodeSignature, { mode: 'event' });

    if (!decision.allowed) {
      if (decision.auditEvent) {
        logGuardAudit(decision.auditEvent);
      }
      this.failedEvents.push({
        event,
        reason: decision.reason,
        correlationId: decision.context.correlationId,
        timestamp: Date.now(),
      });
      return decision;
    }

    const eventId = generateCorrelationId() || generateId();
    const nextGuard = advanceGuardContext(decision.context, nodeSignature, {
      causationId: eventId,
      mode: 'event',
    });

    const envelope: EventEnvelope = {
      eventId,
      timestamp: Date.now(),
      correlationId: nextGuard.correlationId,
      sourceModule,
      payload,
      guardContext: nextGuard,
    };

    console.log(`[DomainEventBus] Emitting: ${event}`, {
      eventId: envelope.eventId,
      correlationId: envelope.correlationId,
      sourceModule: envelope.sourceModule,
      depth: nextGuard.depth,
    });

    this.activeContextStack.push(nextGuard);
    try {
      this.listeners.get(event)?.forEach((cb) => cb(envelope));
    } finally {
      this.activeContextStack.pop();
    }

    this.forwardToCoreEngine(event, sourceModule, payload, envelope);

    return {
      ...decision,
      context: nextGuard,
    };
  }
}

export const eventBus = DomainEventBus.getInstance();
