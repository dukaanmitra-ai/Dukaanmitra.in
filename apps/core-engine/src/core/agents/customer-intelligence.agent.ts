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
    const {
      amount,
      mode,
      confidence,
      phone,
      customerName,
      entryIntent,
      entryType,
    } = event.payload;

    if (typeof amount !== 'number' || amount <= 0 || (typeof confidence === 'number' && confidence < 0.7)) {
      console.warn('Skipping invalid or low-confidence BILL_PARSED event:', { amount, confidence, entryIntent });
      return;
    }

    const effectiveIntent = entryIntent || (mode === 'UDHAAR' ? 'UDHAAR_ENTRY' : 'INSTANT_SALE');
    const effectiveEntryType = entryType || (effectiveIntent === 'UDHAAR_ENTRY' ? 'debit' : 'credit');
    const isJamaRepayment = effectiveIntent === 'JAMA_ENTRY';
    const isUdhaarDebit = effectiveIntent === 'UDHAAR_ENTRY';

    let customer = await this.prisma.customer.findUnique({
      where: { phone },
    });

    if (!customer) {
      customer = await this.prisma.customer.create({
        data: {
          phone,
          name: customerName || undefined,
          totalSales: 0,
          totalOrders: 0,
          metadata: { udhaarBalance: 0 },
        },
      });
    }

    const existingMeta =
      customer.metadata && typeof customer.metadata === 'object' && !Array.isArray(customer.metadata)
        ? (customer.metadata as Record<string, any>)
        : {};
    const prevUdhaarBalance = typeof existingMeta.udhaarBalance === 'number' ? existingMeta.udhaarBalance : 0;
    const balanceDelta = isUdhaarDebit ? amount : isJamaRepayment ? -amount : 0;
    const nextUdhaarBalance = Math.round((prevUdhaarBalance + balanceDelta) * 100) / 100;

    const sale = await this.prisma.sale.create({
      data: {
        customerId: customer.id,
        amount,
        mode,
        source: EventSource.WHATSAPP,
        confidence,
        eventId: event.id,
        metadata: {
          entryIntent: effectiveIntent,
          entryType: effectiveEntryType,
          customerName: customerName || customer.name,
          udhaarBalanceAfter: nextUdhaarBalance,
        },
      },
    });

    const customerUpdateData: Record<string, any> = {
      lastOrderAt: new Date(),
      preferredMode: mode !== 'UNKNOWN' ? mode : customer.preferredMode,
      metadata: {
        ...existingMeta,
        udhaarBalance: nextUdhaarBalance,
        lastEntryIntent: effectiveIntent,
        lastEntryType: effectiveEntryType,
      },
    };

    if (customerName && !customer.name) {
      customerUpdateData.name = customerName;
    }

    // JAMA_ENTRY is a repayment/credit settlement, not a new sale or debt addition
    if (!isJamaRepayment) {
      customerUpdateData.totalSales = { increment: amount };
      customerUpdateData.totalOrders = { increment: 1 };
    }

    const updatedCustomer = await this.prisma.customer.update({
      where: { id: customer.id },
      data: customerUpdateData,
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
        entryIntent: effectiveIntent,
        entryType: effectiveEntryType,
        udhaarBalance: nextUdhaarBalance,
      },
    });
  }

  private async handleSaleAdd(event: BaseEvent): Promise<void> {
    const { amount, mode, phone } = event.payload;

    if (!phone) {
      console.log('Sale without phone number, skipping customer intelligence');
      return;
    }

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

    await this.prisma.sale.create({
      data: {
        customerId: customer.id,
        amount,
        mode,
        source: event.source,
        confidence: event.payload.confidence || 1.0,
        eventId: event.id,
      },
    });

    const updatedCustomer = await this.prisma.customer.update({
      where: { id: customer.id },
      data: {
        totalSales: { increment: amount },
        totalOrders: { increment: 1 },
        lastOrderAt: new Date(),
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
