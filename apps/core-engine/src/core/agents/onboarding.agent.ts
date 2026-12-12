/**
 * OnboardingAgent — UPI-simple merchant onboarding.
 *
 * Flow (all via WhatsApp or the app, no forms):
 *   1. Merchant sends ONBOARD_START (phone verified like a UPI login)
 *   2. Agent replies with business-type choices (pre-generated templates)
 *   3. Merchant picks one by number/voice/photo of their shop board
 *   4. Store is created + starter inventory is seeded (fully editable)
 *   5. STORE_ONBOARDED event → InventoryAgent seeds, ReplyAgent welcomes
 *
 * Internal in-process agent — managed by the core system, not an MCP server.
 */

import { Job } from 'bull';
import { PrismaClient } from '@prisma/client';
import { EventRouter } from '../events/event-router';
import { BaseEvent, EventType, EventSource } from '../events/types';
import { BUSINESS_TEMPLATES, BusinessTemplateDef, getTemplate } from '../templates/business-templates';
import { OnboardingSessionStore } from '../services/onboarding-session.store';

/**
 * Resolves a merchant's template selection from:
 *  - a 1-based numbered choice (e.g. "1", "2")
 *  - an exact template key (e.g. "kirana", "pharmacy")
 *  - a case-insensitive substring match against template name
 */
export function resolveTemplateSelection(selection: string): BusinessTemplateDef | undefined {
  const trimmed = selection.trim();
  if (!trimmed) return undefined;

  if (/^\d+$/.test(trimmed)) {
    const idx = parseInt(trimmed, 10) - 1;
    if (idx >= 0 && idx < BUSINESS_TEMPLATES.length) {
      return BUSINESS_TEMPLATES[idx];
    }
  }

  const exact = getTemplate(trimmed.toLowerCase());
  if (exact) return exact;

  const lower = trimmed.toLowerCase();
  return BUSINESS_TEMPLATES.find(
    t => t.key.toLowerCase() === lower || t.name.toLowerCase().includes(lower)
  );
}

export class OnboardingAgent {
  private readonly sessionStore: OnboardingSessionStore;

  constructor(
    private prisma: PrismaClient,
    private eventRouter: EventRouter,
    sessionStore?: OnboardingSessionStore
  ) {
    this.sessionStore = sessionStore ?? new OnboardingSessionStore(prisma);
  }

  async process(job: Job<BaseEvent>): Promise<void> {
    const event = job.data;

    if (event.type === EventType.ONBOARD_TEMPLATE_SELECTED) {
      await this.handleTemplateSelected(event);
      return;
    }

    if (event.type !== EventType.ONBOARD_START) return;

    const { phone, storeName, templateKey } = event.payload as {
      phone: string; storeName?: string; templateKey?: string;
    };

    // Idempotent: already onboarded?
    const existing = await this.prisma.store.findFirst({ where: { phone } });
    if (existing) {
      await this.sessionStore.markCompleted(phone);
      await this.eventRouter.route({
        type: EventType.OUTBOUND_MESSAGE_READY,
        source: EventSource.SYSTEM,
        payload: {
          phone,
          message: `Aapki dukaan "${existing.name}" pehle se onboard hai ✅ Ab bill photo bhejiye ya voice note — main sambhal lunga.`,
          confidence: 1,
        },
        metadata: { parentEventId: event.id },
      });
      return;
    }

    // If template unknown, persist pending session and ask for choice (simple numbered list)
    const chosen = templateKey ? resolveTemplateSelection(templateKey) : undefined;
    if (!chosen) {
      await this.sessionStore.upsertPending(phone, storeName, event.id, {
        awaiting: 'TEMPLATE_CHOICE',
      });

      const lines = BUSINESS_TEMPLATES.map((t, i) => `${i + 1}. ${t.name}`);
      await this.eventRouter.route({
        type: EventType.OUTBOUND_MESSAGE_READY,
        source: EventSource.SYSTEM,
        payload: {
          phone,
          message:
            `Namaste 🙏 DukaanMitra mein swagat hai!\n\n` +
            (storeName ? `"${storeName}" ke liye — ` : '') +
            `Apni dukaan ka type chuniye (bas number bhejiye, ya bolein):\n\n${lines.join('\n')}\n\n` +
            `Chunne ke baad inventory khud ready ho jayegi — sab kuch edit kar sakte hain. Bilkul UPI jaisa easy!`,
          confidence: 1,
        },
        metadata: { parentEventId: event.id, awaiting: 'TEMPLATE_CHOICE' },
      });
      return;
    }

    await this.createStore(phone, storeName ?? `${chosen.name}`, chosen.key, event);
    await this.sessionStore.markCompleted(phone);
  }

  private async handleTemplateSelected(event: BaseEvent): Promise<void> {
    const { phone, selection, storeName } = event.payload as {
      phone: string; selection: string; storeName?: string;
    };

    const resolved = resolveTemplateSelection(selection);
    if (!resolved) {
      await this.eventRouter.route({
        type: EventType.OUTBOUND_MESSAGE_READY,
        source: EventSource.SYSTEM,
        payload: {
          phone,
          message: `Maaf kijiye, "${selection}" samajh nahi aaya. Kripya 1 se ${BUSINESS_TEMPLATES.length} ke beech number bhejiye.`,
          confidence: 1,
        },
        metadata: { parentEventId: event.id, awaiting: 'TEMPLATE_CHOICE' },
      });
      return;
    }

    const pending = await this.sessionStore.getPending(phone);
    await this.confirmTemplate(
      phone,
      resolved.key,
      storeName ?? pending?.storeName ?? undefined,
      event
    );
  }

  /** Called when merchant confirms a template (by number, name, voice, or photo). */
  async confirmTemplate(
    phone: string,
    templateKey: string,
    storeName?: string,
    parentEvent?: BaseEvent
  ): Promise<void> {
    const template = resolveTemplateSelection(templateKey);
    if (!template) throw new Error(`Unknown template: ${templateKey}`);

    const existing = await this.prisma.store.findFirst({ where: { phone } });
    if (existing) {
      await this.sessionStore.markCompleted(phone);
      return;
    }

    await this.createStore(
      phone,
      storeName ?? template.name,
      template.key,
      parentEvent ?? ({ id: undefined, metadata: undefined } as unknown as BaseEvent)
    );
    await this.sessionStore.markCompleted(phone);
  }

  private async createStore(phone: string, storeName: string, templateKey: string, parent: BaseEvent): Promise<void> {
    const template = getTemplate(templateKey)!;

    const store = await this.prisma.store.create({
      data: {
        name: storeName,
        phone,
        templateId: undefined, // template registry is code-first; DB row optional
        type: template.storeType,
        onboardedAt: new Date(),
        settings: { templateKey, workflows: template.workflows },
      },
    });

    await this.eventRouter.route({
      type: EventType.STORE_ONBOARDED,
      source: EventSource.SYSTEM,
      payload: {
        storeId: store.id,
        phone,
        storeName: store.name,
        templateKey,
        productsSeeded: template.skus.length,
      },
      metadata: { parentEventId: parent?.id },
    });
  }
}
