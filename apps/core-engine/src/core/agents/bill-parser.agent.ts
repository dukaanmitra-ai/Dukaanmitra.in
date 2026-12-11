import { Job } from 'bull';
import { PrismaClient } from '@prisma/client';
import { EventRouter } from '../events/event-router';
import { BaseEvent, EventType, EventSource } from '../events/types';
import { WhatsAppMunimService } from './whatsapp-munim.agent';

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

    if (
      event.type !== EventType.WHATSAPP_MESSAGE_RECEIVED &&
      event.type !== EventType.VOICE_TRANSCRIBED
    ) {
      return;
    }

    const phone = event.payload.phone;
    const message =
      event.type === EventType.VOICE_TRANSCRIBED
        ? event.payload.transcript
        : event.payload.message;
    const message_id = event.payload.message_id;

    if (!message || typeof message !== 'string') {
      return;
    }

    const parsedBill = this.parseBillFromText(message);

    if (parsedBill) {
      await this.eventRouter.route({
        type: EventType.BILL_PARSED,
        source: EventSource.WHATSAPP,
        payload: {
          amount: parsedBill.amount,
          mode: parsedBill.mode,
          confidence: parsedBill.confidence,
          phone: phone,
          customerName: parsedBill.customerName,
          originalMessageId: message_id,
        },
        metadata: {
          ...(event.metadata || {}),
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

    // Shorthand Kirana Khata entry: e.g. "Rahul 500 chini" or "Suresh 250"
    const khataMatch = text.trim().match(/^([a-zA-Z\u0900-\u097F]{2,})\s+(\d+(?:\.\d{1,2})?)(?:\s+(.+))?$/);
    if (khataMatch) {
      const person = khataMatch[1];
      const amount = parseFloat(khataMatch[2]);
      const reserved = new Set(['sale', 'cash', 'upi', 'card', 'add', 'stock', 'total', 'bill', 'item', 'qty']);
      if (amount > 0 && !reserved.has(person.toLowerCase())) {
        return {
          amount,
          mode: 'UDHAAR',
          confidence: 0.85,
          customerName: person,
        };
      }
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
