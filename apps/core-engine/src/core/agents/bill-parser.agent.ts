import { Job } from 'bull';
import { PrismaClient } from '@prisma/client';
import { EventRouter } from '../events/event-router';
import { BaseEvent, EventType, EventSource, KhataEntryIntent } from '../events/types';
import { WhatsAppMunimService, MunimParsedIntent } from './whatsapp-munim.agent';
import { QuotaService } from '../services/quota.service';

export interface ParsedBillResult {
  amount: number;
  mode: string;
  confidence: number;
  customerName?: string;
  intent?: MunimParsedIntent['intent'];
  requiresConfirmation?: boolean;
  entryIntent?: KhataEntryIntent;
  entryType?: 'debit' | 'credit';
  requiresApproval?: boolean;
}

export type ParsedBillTextResult = ParsedBillResult;

export interface PendingProposal {
  proposalId: string;
  amount: number;
  mode: string;
  intent: 'UDHAAR_ENTRY' | 'JAMA_ENTRY' | 'INSTANT_SALE';
  customerName?: string;
  confidence: number;
  source: EventSource;
  originalMessageId?: string;
  parentEventId?: string;
  createdAt: string;
}

export class BillParserAgent {
  private prisma: PrismaClient;
  private eventRouter: EventRouter;
  private munimService: WhatsAppMunimService;
  private quotaService: QuotaService | null;

  constructor(prisma: PrismaClient, eventRouter: EventRouter) {
    this.prisma = prisma;
    this.eventRouter = eventRouter;
    this.munimService = new WhatsAppMunimService();
    this.quotaService = prisma ? new QuotaService(prisma) : null;
  }

  private async resolveStoreIdForPhone(phone: string): Promise<string | null> {
    if (!this.prisma || !phone) return null;
    try {
      const store = await this.prisma.store.findUnique({ where: { phone } });
      if (store) return store.id;

      const staff = await this.prisma.staffMember.findFirst({
        where: { phone, status: 'ACTIVE' },
      });
      return staff ? staff.storeId : null;
    } catch {
      return null;
    }
  }

  async process(job: Job<BaseEvent>): Promise<void> {
    const event = job.data;

    if (
      event.type !== EventType.WHATSAPP_MESSAGE_RECEIVED &&
      event.type !== EventType.VOICE_TRANSCRIBED
    ) {
      return;
    }

    const phone: string = event.payload.phone || '';
    const rawText: string = String(event.payload.message ?? event.payload.transcript ?? '').trim();
    const messageId: string | undefined = event.payload.message_id ?? event.payload.assetId;
    const eventSource: EventSource = event.source || EventSource.WHATSAPP;

    if (!rawText) {
      return;
    }

    // Handle maker-checker confirmation replies: "1" / "HAAN" (approve) or "2" / "NAHI" (cancel)
    if (await this.tryHandleConfirmationReply(phone, rawText, event, eventSource, messageId)) {
      return;
    }

    const parsedBill = this.parseBillFromText(rawText);

    if (parsedBill && parsedBill.amount > 0 && parsedBill.confidence >= 0.7) {
      const parentGuard = event.guardContext
        ? { ...event.guardContext, causationId: event.id ?? event.guardContext.causationId }
        : undefined;
      const storeId = event.payload.storeId || (await this.resolveStoreIdForPhone(phone));
      if (storeId && this.quotaService) {
        const quota = await this.quotaService.consumeMonthlyEntry(storeId);
        if (!quota.allowed) {
          await this.eventRouter.route({
            type: EventType.OUTBOUND_MESSAGE_READY,
            source: EventSource.SYSTEM,
            payload: {
              phone,
              message: `⚠️ Monthly Khata Basic limit reached (${quota.used}/${quota.limit} entries used). Upgrade to Merchant Pro (₹299/mo) for unlimited WhatsApp & web entries: ${quota.upgradeUrl}`,
            },
            metadata: {
              parentEventId: event.id,
              storeId,
              reason: 'QUOTA_EXCEEDED',
            },
            guardContext: parentGuard,
          });
          return;
        }
      }

      await this.eventRouter.route({
        type: EventType.BILL_PARSED,
        source: eventSource,
        payload: {
          amount: parsedBill.amount,
          mode: parsedBill.mode,
          confidence: parsedBill.confidence,
          phone,
          storeId: storeId || undefined,
          customerName: parsedBill.customerName,
          entryIntent: parsedBill.entryIntent,
          entryType: parsedBill.entryType,
          requiresApproval: parsedBill.requiresApproval,
          intent: parsedBill.intent,
          requiresConfirmation: parsedBill.requiresConfirmation,
          originalMessageId: messageId,
        },
        metadata: {
          parentEventId: event.id,
        },
        guardContext: parentGuard,
      });
    } else {
      console.log(`Could not parse bill from message: ${rawText}`);
    }
  }

  private async tryHandleConfirmationReply(
    phone: string,
    rawText: string,
    event: BaseEvent,
    eventSource: EventSource,
    messageId?: string
  ): Promise<boolean> {
    const match = rawText.match(/^(1|haan|2|nahi)(?:\s+([a-z0-9_-]+))?$/i);
    if (!match || !phone || !this.prisma?.customer?.findUnique) {
      return false;
    }

    const decision = match[1].toLowerCase();
    const requestedProposalToken = match[2]?.toLowerCase();
    const isApproved = decision === '1' || decision === 'haan';

    const customer = await this.prisma.customer.findUnique({ where: { phone } });
    if (!customer) {
      return false;
    }

    const metadata = (customer.metadata && typeof customer.metadata === 'object'
      ? { ...(customer.metadata as Record<string, any>) }
      : {}) as Record<string, any>;

    const pendingProposals: Record<string, PendingProposal> =
      metadata.pendingProposals && typeof metadata.pendingProposals === 'object'
        ? { ...metadata.pendingProposals }
        : {};

    const proposalKeys = Object.keys(pendingProposals);
    if (proposalKeys.length === 0) {
      return false;
    }

    let targetKey: string | undefined;
    if (requestedProposalToken) {
      targetKey = proposalKeys.find(
        (key) => key.toLowerCase() === requestedProposalToken || key.toLowerCase().startsWith(requestedProposalToken)
      );
    } else if (metadata.latestProposalId && pendingProposals[metadata.latestProposalId]) {
      targetKey = metadata.latestProposalId;
    } else {
      targetKey = proposalKeys.sort((a, b) => {
        const tA = new Date(pendingProposals[a]?.createdAt || 0).getTime();
        const tB = new Date(pendingProposals[b]?.createdAt || 0).getTime();
        return tB - tA;
      })[0];
    }

    if (!targetKey || !pendingProposals[targetKey]) {
      return false;
    }

    const proposal = pendingProposals[targetKey];
    delete pendingProposals[targetKey];

    const remainingKeys = Object.keys(pendingProposals).sort((a, b) => {
      const tA = new Date(pendingProposals[a]?.createdAt || 0).getTime();
      const tB = new Date(pendingProposals[b]?.createdAt || 0).getTime();
      return tB - tA;
    });

    const nextMetadata: Record<string, any> = {
      ...metadata,
      pendingProposals,
      latestProposalId: remainingKeys[0] ?? null,
    };

    await this.prisma.customer.update({
      where: { id: customer.id },
      data: { metadata: nextMetadata as any },
    });

    if (isApproved) {
      const entryType: 'debit' | 'credit' = proposal.intent === 'UDHAAR_ENTRY' ? 'debit' : 'credit';
      await this.eventRouter.route({
        type: EventType.BILL_PARSED,
        source: proposal.source || eventSource,
        payload: {
          amount: proposal.amount,
          mode: proposal.mode,
          confidence: proposal.confidence,
          phone,
          customerName: proposal.customerName,
          intent: proposal.intent,
          entryIntent: proposal.intent,
          entryType,
          requiresConfirmation: false,
          originalMessageId: proposal.originalMessageId || messageId,
        },
        metadata: {
          parentEventId: event.id,
          approvedProposalId: proposal.proposalId,
        },
      });
    } else {
      await this.eventRouter.route({
        type: EventType.OUTBOUND_MESSAGE_READY,
        source: EventSource.SYSTEM,
        payload: {
          phone,
          message: `❌ Entry cancel kar di gayi (₹${proposal.amount.toFixed(2)} — Proposal ${proposal.proposalId.slice(0, 8)}).`,
          confidence: 1,
        },
        metadata: {
          parentEventId: event.id,
          cancelledProposalId: proposal.proposalId,
        },
      });
    }

    return true;
  }

  public parseBillFromText(text: string): ParsedBillResult | null {
    // First, check with comprehensive WhatsApp Munim parser (handles Udhaar, Jama, Cash, UPI, Hindi/Hinglish)
    const munimIntent = this.munimService.parseMunimMessage(text);
    if (
      munimIntent.amount &&
      munimIntent.amount > 0 &&
      (munimIntent.intent === 'UDHAAR_ENTRY' ||
        munimIntent.intent === 'JAMA_ENTRY' ||
        munimIntent.intent === 'INSTANT_SALE')
    ) {
      const entryIntent: KhataEntryIntent = munimIntent.intent;
      const entryType: 'debit' | 'credit' = entryIntent === 'UDHAAR_ENTRY' ? 'debit' : 'credit';
      return {
        amount: munimIntent.amount,
        mode: munimIntent.mode,
        confidence: munimIntent.confidence,
        customerName: munimIntent.customerName,
        entryIntent,
        entryType,
        requiresApproval: entryIntent === 'UDHAAR_ENTRY' || entryIntent === 'JAMA_ENTRY',
        intent: munimIntent.intent,
        requiresConfirmation: munimIntent.requiresConfirmation,
      };
    }

    // Fallback standard regex
    const amountRegex = /(?:₹|rs\.?|rupees?|inr)\s*(\d+(?:,\d+)*(?:\.\d{1,2})?)/i;
    const match = text.match(amountRegex);

    if (match) {
      const amount = parseFloat(match[1].replace(/,/g, ''));

      let mode = 'UNKNOWN';
      let confidence = 0.7;

      const lowerText = text.toLowerCase();
      if (lowerText.includes('cash')) {
        mode = 'CASH';
        confidence = 0.85;
      } else if (lowerText.includes('upi') || lowerText.includes('online')) {
        mode = 'UPI';
        confidence = 0.85;
      } else if (lowerText.includes('card')) {
        mode = 'CARD';
        confidence = 0.85;
      }

      if (lowerText.includes('sale') || lowerText.includes('sold') || lowerText.includes('payment')) {
        confidence += 0.1;
      }

      return {
        amount,
        mode,
        confidence: Math.min(confidence, 0.95),
        entryIntent: 'INSTANT_SALE',
        entryType: 'credit',
        intent: 'INSTANT_SALE',
        requiresConfirmation: false,
      };
    }

    return null;
  }
}
