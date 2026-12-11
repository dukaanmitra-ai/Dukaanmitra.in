import { Job } from 'bull';
import { PrismaClient } from '@prisma/client';
import { EventRouter } from '../events/event-router';
import { BaseEvent, EventType, EventSource } from '../events/types';
import { LedgerService } from '../services/ledger.service';

export class CustomerIntelligenceAgent {
  private ledgerService: LedgerService;
  private eventRouter: EventRouter;

  constructor(prisma: PrismaClient, eventRouter: EventRouter, ledgerService?: LedgerService) {
    this.ledgerService = ledgerService ?? new LedgerService(prisma);
    this.eventRouter = eventRouter;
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
    const { amount, mode, confidence, phone, storeId, items } = event.payload;

    const result = await this.ledgerService.recordSale({
      amount,
      mode,
      source: EventSource.WHATSAPP,
      confidence,
      phone,
      storeId,
      items,
      eventId: event.id,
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
      },
    });
  }

  private async handleSaleAdd(event: BaseEvent): Promise<void> {
    const { amount, mode, phone, confidence, storeId, items, externalOrderId } = event.payload;

    await this.ledgerService.recordSale({
      amount,
      mode,
      source: event.source,
      confidence: confidence ?? 1.0,
      phone,
      storeId,
      items,
      eventId: event.id,
      externalOrderId,
    });
  }
}
