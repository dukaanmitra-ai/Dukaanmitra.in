import { Job } from 'bull';
import { PrismaClient } from '@prisma/client';
import { EventRouter } from '../events/event-router';
import { BaseEvent, EventType, EventSource } from '../events/types';
import { WhatsAppMunimService } from './whatsapp-munim.agent';
import { QuotaService } from '../services/quota.service';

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

    if (event.type !== EventType.WHATSAPP_MESSAGE_RECEIVED) {
      return;
    }

    const { phone, message, message_id } = event.payload;

    const parsedBill = this.parseBillFromText(message);

    if (parsedBill) {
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
          });
          return;
        }
      }

      await this.eventRouter.route({
        type: EventType.BILL_PARSED,
        source: EventSource.WHATSAPP,
        payload: {
          amount: parsedBill.amount,
          mode: parsedBill.mode,
          confidence: parsedBill.confidence,
          phone: phone,
          storeId: storeId || undefined,
          customerName: parsedBill.customerName,
          originalMessageId: message_id,
        },
        metadata: {
          parentEventId: event.id,
        },
      });
    } else {
      console.log(`Could not parse bill from message: ${message}`);
    }
  }

  public parseBillFromText(text: string): { amount: number; mode: string; confidence: number; customerName?: string } | null {
    // First, check with comprehensive WhatsApp Munim parser (handles Udhaar, Jama, Cash, UPI, Hindi/Hinglish)
    const munimIntent = this.munimService.parseMunimMessage(text);
    if (munimIntent.amount && munimIntent.amount > 0 && munimIntent.intent !== 'UNKNOWN') {
      return {
        amount: munimIntent.amount,
        mode: munimIntent.mode,
        confidence: munimIntent.confidence,
        customerName: munimIntent.customerName,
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
      };
    }

    return null;
  }
}
