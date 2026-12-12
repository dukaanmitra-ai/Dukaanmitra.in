import { Job } from 'bull';
import { PrismaClient } from '@prisma/client';
import { EventRouter } from '../events/event-router';
import { BaseEvent, EventType, EventSource, KhataEntryIntent } from '../events/types';
import { WhatsAppMunimService } from './whatsapp-munim.agent';

export interface ParsedBillTextResult {
  amount: number;
  mode: string;
  confidence: number;
  customerName?: string;
  entryIntent?: KhataEntryIntent;
  entryType?: 'debit' | 'credit';
  requiresApproval?: boolean;
}

export class BillParserAgent {
  private prisma: PrismaClient;
  private eventRouter: EventRouter;
  private munimService: WhatsAppMunimService;

  constructor(prisma: PrismaClient, eventRouter: EventRouter) {
    this.prisma = prisma;
    this.eventRouter = eventRouter;
    this.munimService = new WhatsAppMunimService();
  }

  async process(job: Job<BaseEvent>): Promise<void> {
    const event = job.data;

    if (event.type !== EventType.WHATSAPP_MESSAGE_RECEIVED) {
      return;
    }

    const { phone, message, message_id } = event.payload;

    const parsedBill = this.parseBillFromText(message);

    if (parsedBill && parsedBill.amount > 0 && parsedBill.confidence >= 0.7) {
      await this.eventRouter.route({
        type: EventType.BILL_PARSED,
        source: EventSource.WHATSAPP,
        payload: {
          amount: parsedBill.amount,
          mode: parsedBill.mode,
          confidence: parsedBill.confidence,
          phone: phone,
          customerName: parsedBill.customerName,
          entryIntent: parsedBill.entryIntent,
          entryType: parsedBill.entryType,
          requiresApproval: parsedBill.requiresApproval,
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

  public parseBillFromText(text: string): ParsedBillTextResult | null {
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
      };
    }

    return null;
  }
}
