import { Job } from 'bull';
import { PrismaClient } from '@prisma/client';
import { EventRouter } from '../events/event-router';
import { BaseEvent, EventType, EventSource } from '../events/types';
import { LedgerService, SaleLedgerIntent } from '../services/ledger.service';
import { WhatsAppMunimService } from './whatsapp-munim.agent';

export class CustomerIntelligenceAgent {
  private ledgerService: LedgerService;
  private eventRouter: EventRouter;
  private munimService: WhatsAppMunimService;

  constructor(prisma: PrismaClient, eventRouter: EventRouter, ledgerService?: LedgerService) {
    this.ledgerService = ledgerService ?? new LedgerService(prisma);
    this.eventRouter = eventRouter;
    this.munimService = new WhatsAppMunimService();
  }

  async process(job: Job<BaseEvent>): Promise<void> {
    const event = job.data;

    if (event.type === EventType.BILL_PARSED) {
      await this.handleBillParsed(event);
    } else if (event.type === EventType.SALE_ADD) {
      await this.handleSaleAdd(event);
    }
  }

  private async handleBillParsed(event: BaseEvent): Promise<void> {
    const {
      amount,
      mode,
      confidence,
      phone,
      storeId,
      items,
      intent,
      customerName,
      requiresConfirmation,
      originalMessageId,
    } = event.payload;

    const resolvedIntent: SaleLedgerIntent =
      intent === 'UDHAAR_ENTRY' || intent === 'JAMA_ENTRY' || intent === 'INSTANT_SALE'
        ? intent
        : mode === 'UDHAAR'
          ? 'UDHAAR_ENTRY'
          : 'INSTANT_SALE';

    // Maker-checker gate: hold high-value/unconfirmed entries as pending proposals
    if (requiresConfirmation === true && phone) {
      const { customer, proposalId } = await this.ledgerService.holdPendingProposal({
        phone,
        customerName,
        amount,
        mode,
        intent: resolvedIntent,
        confidence,
        source: event.source || EventSource.WHATSAPP,
        originalMessageId,
        parentEventId: event.id,
      });

      const confirmationSlip = this.munimService.generateConfirmationSlip(proposalId, {
        intent: resolvedIntent,
        customerName: customerName || customer.name || 'Grahak',
        amount,
        mode: (mode || 'UNKNOWN') as any,
        rawText: '',
        confidence: confidence ?? 0.9,
        requiresConfirmation: true,
      });

      await this.eventRouter.route({
        type: EventType.OUTBOUND_MESSAGE_READY,
        source: EventSource.SYSTEM,
        payload: {
          phone,
          message: confirmationSlip,
          confidence,
        },
        metadata: {
          parentEventId: event.id,
          proposalId,
          requiresConfirmation: true,
        },
      });
      return;
    }

    const result = await this.ledgerService.recordSale({
      amount,
      mode: resolvedIntent === 'UDHAAR_ENTRY' ? mode || 'UDHAAR' : mode,
      source: event.source || EventSource.WHATSAPP,
      confidence,
      phone,
      customerName,
      storeId,
      items,
      eventId: event.id,
      intent: resolvedIntent,
      originalMessageId,
    });

    if (result.deduplicated || !result.customer) {
      return;
    }

    await this.eventRouter.route({
      type: EventType.CUSTOMER_UPDATED,
      source: EventSource.SYSTEM,
      payload: {
        customerId: result.customer.id,
        phone: result.customer.phone,
        totalSales: Number(result.customer.totalSales),
        totalOrders: result.customer.totalOrders,
        lastOrderAt: result.customer.lastOrderAt || new Date(),
      },
      metadata: {
        parentEventId: event.id,
        saleId: result.sale.id,
        ...(resolvedIntent !== 'INSTANT_SALE' ? { intent: resolvedIntent } : {}),
        ...(result.creditBalance !== undefined ? { creditBalance: result.creditBalance } : {}),
        ...(resolvedIntent === 'JAMA_ENTRY' ? { settlementAmount: amount } : {}),
      },
    });
  }

  private async handleSaleAdd(event: BaseEvent): Promise<void> {
    const {
      amount,
      mode,
      phone,
      confidence,
      storeId,
      items,
      externalOrderId,
      orderId,
      transactionId,
      buyerName,
      source: payloadSource,
    } = event.payload;

    const saleMetadata =
      orderId || transactionId || items
        ? {
            ...(orderId ? { ondc_order_id: orderId, orderId } : {}),
            ...(transactionId ? { transaction_id: transactionId } : {}),
            ...(items ? { items } : {}),
          }
        : undefined;

    await this.ledgerService.recordSale({
      amount,
      mode,
      source: payloadSource || event.source,
      confidence: confidence ?? 1.0,
      phone,
      customerName: buyerName,
      storeId,
      items,
      eventId: event.id,
      externalOrderId: externalOrderId ?? orderId,
      ...(saleMetadata ? { metadata: saleMetadata } : {}),
    });
  }
}
