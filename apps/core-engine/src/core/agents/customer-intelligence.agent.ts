import { Job } from 'bull';
import { PrismaClient } from '@prisma/client';
import { EventRouter } from '../events/event-router';
import { BaseEvent, EventType, EventSource } from '../events/types';
import { WhatsAppMunimService } from './whatsapp-munim.agent';
import { PendingProposal } from './bill-parser.agent';

export class CustomerIntelligenceAgent {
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
      intent,
      customerName,
      requiresConfirmation,
      originalMessageId,
    } = event.payload;

    let customer = await this.prisma.customer.findUnique({
      where: { phone },
    });

    if (!customer) {
      customer = await this.prisma.customer.create({
        data: {
          phone,
          ...(customerName ? { name: customerName } : {}),
          totalSales: 0,
          totalOrders: 0,
        },
      });
    }

    const existingMetadata = (customer.metadata && typeof customer.metadata === 'object'
      ? { ...(customer.metadata as Record<string, any>) }
      : {}) as Record<string, any>;

    const resolvedIntent: 'UDHAAR_ENTRY' | 'JAMA_ENTRY' | 'INSTANT_SALE' =
      intent === 'UDHAAR_ENTRY' || intent === 'JAMA_ENTRY' || intent === 'INSTANT_SALE'
        ? intent
        : mode === 'UDHAAR'
          ? 'UDHAAR_ENTRY'
          : 'INSTANT_SALE';

    // Maker-checker gate: hold high-value/unconfirmed entries as pending proposals
    if (requiresConfirmation === true) {
      const proposalId = `prop_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const pendingProposals: Record<string, PendingProposal> =
        existingMetadata.pendingProposals && typeof existingMetadata.pendingProposals === 'object'
          ? { ...existingMetadata.pendingProposals }
          : {};

      pendingProposals[proposalId] = {
        proposalId,
        amount,
        mode,
        intent: resolvedIntent,
        customerName: customerName || customer.name || undefined,
        confidence,
        source: event.source || EventSource.WHATSAPP,
        originalMessageId,
        parentEventId: event.id,
        createdAt: new Date().toISOString(),
      };

      await this.prisma.customer.update({
        where: { id: customer.id },
        data: {
          metadata: {
            ...existingMetadata,
            pendingProposals,
            latestProposalId: proposalId,
          } as any,
        },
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

    const saleSource = event.source || EventSource.WHATSAPP;

    if (resolvedIntent === 'UDHAAR_ENTRY') {
      const previousCreditBalance = Number(existingMetadata.creditBalance || 0);
      const nextCreditBalance = previousCreditBalance + amount;

      const sale = await this.prisma.sale.create({
        data: {
          customerId: customer.id,
          amount,
          mode: mode || 'UDHAAR',
          source: saleSource,
          confidence,
          eventId: event.id,
          metadata: {
            ledgerType: 'UDHAAR_ENTRY',
            intent: 'UDHAAR_ENTRY',
            customerName: customerName || customer.name || undefined,
            previousCreditBalance,
            creditBalance: nextCreditBalance,
            originalMessageId,
          },
        },
      });

      const updatedCustomer = await this.prisma.customer.update({
        where: { id: customer.id },
        data: {
          ...(customerName && !customer.name ? { name: customerName } : {}),
          lastOrderAt: new Date(),
          metadata: {
            ...existingMetadata,
            creditBalance: nextCreditBalance,
          } as any,
        },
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
          intent: 'UDHAAR_ENTRY',
          creditBalance: nextCreditBalance,
        },
      });
      return;
    }

    if (resolvedIntent === 'JAMA_ENTRY') {
      const previousCreditBalance = Number(existingMetadata.creditBalance || 0);
      const nextCreditBalance = Math.max(0, previousCreditBalance - amount);
      const overpayment = Math.max(0, amount - previousCreditBalance);

      const sale = await this.prisma.sale.create({
        data: {
          customerId: customer.id,
          amount,
          mode,
          source: saleSource,
          confidence,
          eventId: event.id,
          metadata: {
            ledgerType: 'JAMA_ENTRY',
            intent: 'JAMA_ENTRY',
            customerName: customerName || customer.name || undefined,
            settlementAmount: amount,
            previousCreditBalance,
            creditBalance: nextCreditBalance,
            overpayment,
            originalMessageId,
          },
        },
      });

      const updatedCustomer = await this.prisma.customer.update({
        where: { id: customer.id },
        data: {
          ...(customerName && !customer.name ? { name: customerName } : {}),
          lastOrderAt: new Date(),
          metadata: {
            ...existingMetadata,
            creditBalance: nextCreditBalance,
          } as any,
        },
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
          intent: 'JAMA_ENTRY',
          creditBalance: nextCreditBalance,
          settlementAmount: amount,
        },
      });
      return;
    }

    // Default: INSTANT_SALE
    const sale = await this.prisma.sale.create({
      data: {
        customerId: customer.id,
        amount,
        mode,
        source: saleSource,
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
    const {
      amount,
      mode,
      phone,
      storeId,
      saleId,
      orderId,
      transactionId,
      buyerName,
      items,
      gst,
      source: payloadSource,
    } = event.payload;
    const normalizedPhone = typeof phone === 'string' && phone.trim().length > 0 ? phone.trim() : null;

    // Idempotency guard: skip duplicate insertions for the same event.id or ONDC orderId
    const orConditions: Array<Record<string, any>> = [];
    if (event.id) {
      orConditions.push({ eventId: event.id });
    }
    if (orderId) {
      orConditions.push({ metadata: { path: ['ondc_order_id'], equals: orderId } });
    }
    if (!saleId && orConditions.length > 0 && typeof this.prisma.sale?.findFirst === 'function') {
      const existingSale = await this.prisma.sale.findFirst({
        where: { OR: orConditions },
      });
      if (existingSale) {
        console.log(`Sale already recorded for event=${event.id} orderId=${orderId}; skipping duplicate`);
        return;
      }
    }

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
            ...(buyerName ? { name: buyerName } : {}),
            totalSales: 0,
            totalOrders: 0,
          },
        });
      }
      customerId = customer.id;
    }

    const saleMetadata =
      orderId || transactionId || items || gst
        ? {
            ...(orderId ? { ondc_order_id: orderId, orderId } : {}),
            ...(transactionId ? { transaction_id: transactionId } : {}),
            ...(items ? { items } : {}),
            ...(gst ? { gst } : {}),
          }
        : undefined;

    // Persist the Sale record unless it was already created synchronously (e.g. POS checkout)
    if (!saleId) {
      await this.prisma.sale.create({
        data: {
          ...(storeId ? { storeId } : {}),
          customerId,
          amount,
          mode,
          source: payloadSource || event.source,
          confidence: event.payload.confidence || 1.0,
          eventId: event.id,
          ...(saleMetadata ? { metadata: saleMetadata } : {}),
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
        ...(buyerName && !customer.name ? { name: buyerName } : {}),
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
