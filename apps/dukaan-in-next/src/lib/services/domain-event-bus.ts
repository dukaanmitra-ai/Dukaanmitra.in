
'use client';

/**
 * DomainEventBus: Decouples the Deterministic Core from side-effects.
 * Implements a standard Event Envelope for enterprise tracing.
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

    const eventId = generateCorrelationId();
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
      this.listeners.get(event)?.forEach(cb => cb(envelope));
    } finally {
      this.activeContextStack.pop();
    }

    return {
      ...decision,
      context: nextGuard,
    };
  }
}

export const eventBus = DomainEventBus.getInstance();
