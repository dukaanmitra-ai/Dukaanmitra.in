import { Job } from 'bull';
import { PrismaClient } from '@prisma/client';
import { EventRouter } from '../events/event-router';
import { BaseEvent, EventType, EventSource } from '../events/types';

export class CustomerIntelligenceAgent {
  private prisma: PrismaClient;
  private eventRouter: EventRouter;

  constructor(prisma: PrismaClient, eventRouter: EventRouter) {
    this.prisma = prisma;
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
    const { amount, mode, confidence, phone } = event.payload;

    let customer = await this.prisma.customer.findUnique({
      where: { phone },
    });

    if (!customer) {
      customer = await this.prisma.customer.create({
        data: {
          phone,
          totalSales: 0,
          totalOrders: 0,
        },
      });
    }

    const sale = await this.prisma.sale.create({
      data: {
        customerId: customer.id,
        amount,
        mode,
        source: EventSource.WHATSAPP,
        confidence,
        eventId: event.id,
      },
    });

    const updatedCustomer = await this.prisma.customer.update({
      where: { id: customer.id },
      data: {
        totalSales: { increment: amount },
        totalOrders: { increment: 1 },
        lastOrderAt: new Date(),
        preferredMode: mode !== 'UNKNOWN' ? mode : customer.preferredMode,
      },
    });

    const averageOrderValue = updatedCustomer.totalOrders > 0
      ? updatedCustomer.totalSales / updatedCustomer.totalOrders
      : 0;

    await this.prisma.customer.update({
      where: { id: customer.id },
      data: { averageOrderValue },
    });

    await this.eventRouter.route({
      type: EventType.CUSTOMER_UPDATED,
      source: EventSource.SYSTEM,
      payload: {
        customerId: updatedCustomer.id,
        phone: updatedCustomer.phone,
        totalSales: updatedCustomer.totalSales,
        totalOrders: updatedCustomer.totalOrders,
        lastOrderAt: updatedCustomer.lastOrderAt || new Date(),
      },
      metadata: {
        parentEventId: event.id,
        saleId: sale.id,
      },
    });
  }

  private async handleSaleAdd(event: BaseEvent): Promise<void> {
    const { amount, mode, phone, storeId, saleId } = event.payload;
    const normalizedPhone = typeof phone === 'string' && phone.trim().length > 0 ? phone.trim() : null;

    let customerId: string | null = null;
    let customer: any = null;

    if (normalizedPhone) {
      customer = await this.prisma.customer.findUnique({
        where: { phone: normalizedPhone },
      });

      if (!customer) {
        customer = await this.prisma.customer.create({
          data: {
            phone: normalizedPhone,
            totalSales: 0,
            totalOrders: 0,
          },
        });
      }
      customerId = customer.id;
    }

    // Persist the Sale record unless it was already created synchronously (e.g. POS checkout)
    if (!saleId) {
      await this.prisma.sale.create({
        data: {
          storeId: storeId || null,
          customerId,
          amount,
          mode,
          source: event.source,
          confidence: event.payload.confidence || 1.0,
          eventId: event.id,
        },
      });
    }

    // Customer LTV aggregation runs only when a customer phone number is present
    if (!customer) {
      return;
    }

    const updatedCustomer = await this.prisma.customer.update({
      where: { id: customer.id },
      data: {
        totalSales: { increment: amount },
        totalOrders: { increment: 1 },
        lastOrderAt: new Date(),
        preferredMode: mode && mode !== 'UNKNOWN' ? mode : customer.preferredMode,
      },
    });

    const averageOrderValue = updatedCustomer.totalOrders > 0
      ? updatedCustomer.totalSales / updatedCustomer.totalOrders
      : 0;

    await this.prisma.customer.update({
      where: { id: customer.id },
      data: { averageOrderValue },
    });
  }
}
