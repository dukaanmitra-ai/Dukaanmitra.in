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
      entryIntent,
      entryType,
      requiresConfirmation,
      originalMessageId,
    } = event.payload;

    if (typeof amount !== 'number' || amount <= 0 || (typeof confidence === 'number' && confidence < 0.7)) {
      console.warn('Skipping invalid or low-confidence BILL_PARSED event:', { amount, confidence, intent: entryIntent || intent });
      return;
    }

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
          metadata: { creditBalance: 0, udhaarBalance: 0 },
        },
      });
    }

    const existingMetadata = (customer.metadata && typeof customer.metadata === 'object' && !Array.isArray(customer.metadata)
      ? { ...(customer.metadata as Record<string, any>) }
      : {}) as Record<string, any>;

    const rawIntent = entryIntent || intent;
    const resolvedIntent: 'UDHAAR_ENTRY' | 'JAMA_ENTRY' | 'INSTANT_SALE' =
      rawIntent === 'UDHAAR_ENTRY' || rawIntent === 'JAMA_ENTRY' || rawIntent === 'INSTANT_SALE'
        ? rawIntent
        : mode === 'UDHAAR'
          ? 'UDHAAR_ENTRY'
          : 'INSTANT_SALE';
    const resolvedEntryType: 'debit' | 'credit' =
      entryType || (resolvedIntent === 'UDHAAR_ENTRY' ? 'debit' : 'credit');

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
    const previousCreditBalance = Number(
      existingMetadata.creditBalance ?? existingMetadata.udhaarBalance ?? 0
    );

    if (resolvedIntent === 'UDHAAR_ENTRY') {
      const nextCreditBalance = Math.round((previousCreditBalance + amount) * 100) / 100;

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
            entryIntent: 'UDHAAR_ENTRY',
            entryType: resolvedEntryType,
            customerName: customerName || customer.name || undefined,
            previousCreditBalance,
            creditBalance: nextCreditBalance,
            udhaarBalanceAfter: nextCreditBalance,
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
            udhaarBalance: nextCreditBalance,
            lastEntryIntent: 'UDHAAR_ENTRY',
            lastEntryType: resolvedEntryType,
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
          entryIntent: 'UDHAAR_ENTRY',
          entryType: resolvedEntryType,
          creditBalance: nextCreditBalance,
          udhaarBalance: nextCreditBalance,
        },
      });
      return;
    }

    if (resolvedIntent === 'JAMA_ENTRY') {
      const nextCreditBalance = Math.round(Math.max(0, previousCreditBalance - amount) * 100) / 100;
      const overpayment = Math.round(Math.max(0, amount - previousCreditBalance) * 100) / 100;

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
            entryIntent: 'JAMA_ENTRY',
            entryType: resolvedEntryType,
            customerName: customerName || customer.name || undefined,
            settlementAmount: amount,
            previousCreditBalance,
            creditBalance: nextCreditBalance,
            udhaarBalanceAfter: nextCreditBalance,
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
            udhaarBalance: nextCreditBalance,
            lastEntryIntent: 'JAMA_ENTRY',
            lastEntryType: resolvedEntryType,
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
          entryIntent: 'JAMA_ENTRY',
          entryType: resolvedEntryType,
          creditBalance: nextCreditBalance,
          udhaarBalance: nextCreditBalance,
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
        metadata: {
          entryIntent: resolvedIntent,
          entryType: resolvedEntryType,
          customerName: customerName || customer.name,
          udhaarBalanceAfter: previousCreditBalance,
        },
      },
    });

    const customerUpdateData: Record<string, any> = {
      lastOrderAt: new Date(),
      preferredMode: mode !== 'UNKNOWN' ? mode : customer.preferredMode,
      totalSales: { increment: amount },
      totalOrders: { increment: 1 },
      metadata: {
        ...existingMetadata,
        creditBalance: previousCreditBalance,
        udhaarBalance: previousCreditBalance,
        lastEntryIntent: resolvedIntent,
        lastEntryType: resolvedEntryType,
      },
    };

    if (customerName && !customer.name) {
      customerUpdateData.name = customerName;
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
        entryIntent: resolvedIntent,
        entryType: resolvedEntryType,
        udhaarBalance: previousCreditBalance,
      },
    });
  }

  private async handleSaleAdd(event: BaseEvent): Promise<void> {
    const {
      amount,
      mode,
      phone,
      orderId,
      transactionId,
      buyerName,
      items,
      source: payloadSource,
    } = event.payload;

    if (!phone) {
      console.log('Sale without phone number, skipping customer intelligence');
      return;
    }

    // Idempotency guard: skip duplicate insertions for the same event.id or ONDC orderId
    const orConditions: Array<Record<string, any>> = [];
    if (event.id) {
      orConditions.push({ eventId: event.id });
    }
    if (orderId) {
      orConditions.push({ metadata: { path: ['ondc_order_id'], equals: orderId } });
    }
    if (orConditions.length > 0 && typeof this.prisma.sale?.findFirst === 'function') {
      const existingSale = await this.prisma.sale.findFirst({
        where: { OR: orConditions },
      });
      if (existingSale) {
        console.log(`Sale already recorded for event=${event.id} orderId=${orderId}; skipping duplicate`);
        return;
      }
    }

    let customer = await this.prisma.customer.findUnique({
      where: { phone },
    });

    if (!customer) {
      customer = await this.prisma.customer.create({
        data: {
          phone,
          ...(buyerName ? { name: buyerName } : {}),
          totalSales: 0,
          totalOrders: 0,
        },
      });
    }

    const saleMetadata =
      orderId || transactionId || items
        ? {
            ...(orderId ? { ondc_order_id: orderId, orderId } : {}),
            ...(transactionId ? { transaction_id: transactionId } : {}),
            ...(items ? { items } : {}),
          }
        : undefined;

    await this.prisma.sale.create({
      data: {
        customerId: customer.id,
        amount,
        mode,
        source: payloadSource || event.source,
        confidence: event.payload.confidence || 1.0,
        eventId: event.id,
        ...(saleMetadata ? { metadata: saleMetadata } : {}),
      },
    });

    const updatedCustomer = await this.prisma.customer.update({
      where: { id: customer.id },
      data: {
        ...(buyerName && !customer.name ? { name: buyerName } : {}),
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
