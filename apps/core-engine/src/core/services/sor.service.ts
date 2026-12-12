import crypto from 'crypto';
import { PrismaClient } from '@prisma/client';
import { EventRouter } from '../events/event-router';
import { EventSource, EventType } from '../events/types';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  OutboxService,
} from '../outbox/outbox.service';
import { ActorContext, APPROVER_ROLES } from '../outbox/rbac';

export interface OnboardStoreInput {
  id?: string;
  name: string;
  phone: string;
  ownerId?: string;
  type?: string;
  address?: string;
  gstin?: string;
  mrr?: number;
  templateKey?: string;
  settings?: Record<string, unknown>;
}

export interface RecordLedgerEntryInput {
  storeId: string;
  customerPhone: string;
  customerName?: string;
  entryType: 'credit' | 'payment' | 'sale';
  amount: number;
  item?: string;
  notes?: string;
  source?: string;
  idempotencyKey?: string;
  correlationId?: string;
  metadata?: Record<string, unknown>;
}

export interface CreateProposalInput {
  storeId: string;
  actionType: string;
  payload: Record<string, unknown>;
  riskLevel?: 'MEDIUM' | 'HIGH' | 'CRITICAL';
  requiredRoles?: string[];
  idempotencyKey?: string;
  expiresInMinutes?: number;
}

export class StoreLockedError extends Error {
  public readonly statusCode = 403;
  constructor(message: string) {
    super(message);
    this.name = 'StoreLockedError';
  }
}

/**
 * SystemOfRecordService: Authoritative PostgreSQL + Redis service for stores,
 * khata ledger entries, customer balances, approval proposals, and MRR summaries.
 */
export class SystemOfRecordService {
  constructor(
    private prisma: PrismaClient,
    private eventRouter: EventRouter,
    private outboxService: OutboxService
  ) {}

  async onboardStore(input: OnboardStoreInput, actor: ActorContext) {
    const store = await this.prisma.$transaction(async (tx: any) => {
      const existingByPhone = await tx.store.findUnique({
        where: { phone: input.phone },
      });

      const savedStore = existingByPhone
        ? await tx.store.update({
            where: { id: existingByPhone.id },
            data: {
              name: input.name,
              ownerId: input.ownerId ?? existingByPhone.ownerId ?? actor.id,
              type: input.type || existingByPhone.type,
              address: input.address ?? existingByPhone.address,
              gstin: input.gstin ?? existingByPhone.gstin,
              mrr: input.mrr ?? existingByPhone.mrr,
              settings: (input.settings ?? existingByPhone.settings) as any,
              onboardedAt: existingByPhone.onboardedAt || new Date(),
            },
          })
        : await tx.store.create({
            data: {
              ...(input.id ? { id: input.id } : {}),
              name: input.name,
              phone: input.phone,
              ownerId: input.ownerId || actor.id,
              type: input.type || 'retail',
              status: 'active',
              address: input.address,
              gstin: input.gstin,
              mrr: input.mrr ?? 0,
              settings: (input.settings || {}) as any,
              onboardedAt: new Date(),
            },
          });

      const memberUserId = input.ownerId || actor.id;
      if (tx.storeMembership?.upsert) {
        await tx.storeMembership.upsert({
          where: {
            storeId_userId: {
              storeId: savedStore.id,
              userId: memberUserId,
            },
          },
          update: { status: 'active' },
          create: {
            storeId: savedStore.id,
            userId: memberUserId,
            role: actor.role === 'super_admin' ? 'super_admin' : 'client',
            status: 'active',
          },
        });
      }

      return savedStore;
    });

    await this.outboxService.ingestEvent(
      {
        type: EventType.MERCHANT_ONBOARDING_HANDOFF,
        source: EventSource.APP,
        idempotencyKey: `store-onboard:${store.id}`,
        payload: {
          storeId: store.id,
          storeName: store.name,
          phone: store.phone,
          templateKey: input.templateKey,
          salesRepId: actor.id,
        },
        metadata: { actorId: actor.id, actorRole: actor.role },
      },
      actor
    );

    return store;
  }

  async listStores(options: { cursor?: string; limit?: number; search?: string } = {}) {
    const take = Math.min(Math.max(options.limit || 50, 1), 100);
    const where = options.search
      ? {
          OR: [
            { name: { contains: options.search, mode: 'insensitive' as const } },
            { phone: { contains: options.search, mode: 'insensitive' as const } },
          ],
        }
      : undefined;

    const rows = await (this.prisma.store as any).findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: take + 1,
      ...(options.cursor
        ? {
            cursor: { id: options.cursor },
            skip: 1,
          }
        : {}),
    });

    const hasNextPage = rows.length > take;
    const stores = hasNextPage ? rows.slice(0, take) : rows;
    const nextCursor = hasNextPage && stores.length > 0 ? stores[stores.length - 1].id : null;

    return { stores, hasNextPage, nextCursor };
  }

  async getStore(storeId: string) {
    const store = await (this.prisma.store as any).findUnique({
      where: { id: storeId },
    });
    if (!store) {
      throw new NotFoundError(`Store '${storeId}' not found`);
    }
    return store;
  }

  /**
   * Records a khata ledger entry (`credit`, `payment`, or `sale`) atomically
   * in PostgreSQL with strict idempotency key deduplication so duplicate retries
   * never double-count balances, sales, or MRR.
   */
  async recordLedgerEntry(input: RecordLedgerEntryInput, actor: ActorContext) {
    if (!Number.isFinite(input.amount) || input.amount <= 0) {
      throw new Error('Ledger entry amount must be a positive finite number');
    }

    const idempotencyKey =
      input.idempotencyKey?.trim() ||
      `khata:${input.storeId}:${input.customerPhone}:${input.entryType}:${crypto.randomUUID()}`;

    const txResult = await this.prisma.$transaction(async (tx: any) => {
      // 1. Idempotency check
      const existing = await tx.khataLedgerEntry.findUnique({
        where: { idempotencyKey },
      });
      if (existing) {
        const existingCustomer = existing.customerId
          ? await tx.customer.findUnique({ where: { id: existing.customerId } })
          : null;
        return {
          duplicate: true,
          entry: existing,
          customer: existingCustomer,
        };
      }

      // 2. Verify store exists and is active
      const store = await tx.store.findUnique({ where: { id: input.storeId } });
      if (!store) {
        throw new NotFoundError(`Store '${input.storeId}' not found`);
      }
      if (store.status === 'locked' || store.status === 'suspended') {
        throw new StoreLockedError(
          `Store '${input.storeId}' subscription is ${store.status}; ledger writes blocked.`
        );
      }

      // 3. Upsert customer & compute new udhaar balance and lifecycle status
      const existingCustomer = await tx.customer.findUnique({
        where: { phone: input.customerPhone },
      });

      const udhaarDelta =
        input.entryType === 'credit'
          ? input.amount
          : input.entryType === 'payment'
            ? -input.amount
            : 0;
      const salesDelta = input.entryType === 'payment' ? 0 : input.amount;

      let customer: any;
      if (!existingCustomer) {
        const nextBalance = Math.round(udhaarDelta * 100) / 100;
        customer = await tx.customer.create({
          data: {
            storeId: input.storeId,
            phone: input.customerPhone,
            name: input.customerName || `Grahak ${input.customerPhone.slice(-4)}`,
            totalSales: salesDelta,
            totalOrders: 1,
            balance: nextBalance,
            visitCount: 1,
            lifecycleStatus: 'NEW',
            lastOrderAt: new Date(),
            averageOrderValue: salesDelta,
          },
        });
      } else {
        const nextVisits = (existingCustomer.visitCount || 0) + 1;
        const nextOrders = (existingCustomer.totalOrders || 0) + 1;
        const nextTotalSales = Math.round(((existingCustomer.totalSales || 0) + salesDelta) * 100) / 100;
        const nextBalance = Math.round(((existingCustomer.balance || 0) + udhaarDelta) * 100) / 100;
        const nextLifecycle = nextVisits >= 5 ? 'LOYAL' : 'REGULAR';

        customer = await tx.customer.update({
          where: { id: existingCustomer.id },
          data: {
            storeId: existingCustomer.storeId || input.storeId,
            ...(input.customerName && !existingCustomer.name ? { name: input.customerName } : {}),
            totalSales: nextTotalSales,
            totalOrders: nextOrders,
            balance: nextBalance,
            visitCount: nextVisits,
            lifecycleStatus: nextLifecycle,
            lastOrderAt: new Date(),
            averageOrderValue: nextOrders > 0 ? nextTotalSales / nextOrders : 0,
          },
        });
      }

      // 4. Persist KhataLedgerEntry
      const entry = await tx.khataLedgerEntry.create({
        data: {
          storeId: input.storeId,
          customerId: customer.id,
          customerPhone: input.customerPhone,
          customerName: input.customerName || customer.name,
          entryType: input.entryType,
          amount: input.amount,
          balanceAfter: customer.balance,
          item: input.item || 'Saman',
          notes: input.notes,
          source: input.source || 'APP',
          idempotencyKey,
          actorId: actor.id,
          actorRole: actor.role,
          correlationId: input.correlationId,
          metadata: (input.metadata || {}) as any,
        },
      });

      // 5. Update Store aggregate totals atomically
      const nextStoreSales = Math.round(((store.totalSales || 0) + salesDelta) * 100) / 100;
      const nextStoreUdhaar = Math.max(
        0,
        Math.round(((store.totalUdhaar || 0) + udhaarDelta) * 100) / 100
      );

      await tx.store.update({
        where: { id: input.storeId },
        data: {
          totalSales: nextStoreSales,
          totalUdhaar: nextStoreUdhaar,
        },
      });

      return {
        duplicate: false,
        entry,
        customer,
      };
    });

    if (!txResult.duplicate) {
      const eventResult = await this.outboxService.ingestEvent(
        {
          type: EventType.KHATA_PARSED,
          source: EventSource.APP,
          idempotencyKey: `khata-event:${idempotencyKey}`,
          payload: {
            shopId: input.storeId,
            storeId: input.storeId,
            entryId: txResult.entry.id,
            customerPhone: input.customerPhone,
            customerName: txResult.entry.customerName,
            amount: input.amount,
            entryType: input.entryType,
            item: txResult.entry.item,
            source: txResult.entry.source,
            balanceAfter: txResult.entry.balanceAfter,
          },
          metadata: {
            actorId: actor.id,
            actorRole: actor.role,
            correlationId: input.correlationId,
          },
        },
        actor
      );

      if (!eventResult.duplicate) {
        await this.eventRouter.dispatchInternal(eventResult.event);
      }

      await this.outboxService.recordAudit({
        storeId: input.storeId,
        actorId: actor.id,
        actorRole: actor.role,
        action: `ledger:${input.entryType}`,
        endpoint: `/api/v1/stores/${input.storeId}/ledger`,
        outcome: 'ALLOWED',
        statusCode: 201,
        metadata: {
          entryId: txResult.entry.id,
          idempotencyKey,
          amount: input.amount,
          outboxId: eventResult.outboxId,
        },
      });
    }

    return txResult;
  }

  async listLedgerEntries(storeId: string, limitCount: number = 50) {
    const take = Math.min(Math.max(limitCount, 1), 200);
    return (this.prisma as any).khataLedgerEntry.findMany({
      where: { storeId },
      orderBy: { createdAt: 'desc' },
      take,
    });
  }

  async listStoreCustomers(storeId: string, options: { minBalance?: number; limit?: number } = {}) {
    const take = Math.min(Math.max(options.limit || 50, 1), 200);
    const where: Record<string, any> = { storeId };
    if (typeof options.minBalance === 'number') {
      where.balance = { gt: options.minBalance };
    }
    return (this.prisma.customer as any).findMany({
      where,
      orderBy: { balance: 'desc' },
      take,
    });
  }

  /**
   * Persists an AI / high-risk ApprovalProposal in PostgreSQL and opens an
   * ApprovalCheckpoint + paused WorkflowOutbox row (`AWAITING_APPROVAL`).
   */
  async createProposal(input: CreateProposalInput, actor: ActorContext) {
    const idempotencyKey =
      input.idempotencyKey?.trim() ||
      `proposal:${input.storeId}:${input.actionType}:${crypto.randomUUID()}`;

    const existing = await (this.prisma as any).approvalProposal.findUnique({
      where: { idempotencyKey },
    });
    if (existing) {
      return { proposal: existing, duplicate: true };
    }

    const store = await (this.prisma.store as any).findUnique({
      where: { id: input.storeId },
    });
    if (!store) {
      throw new NotFoundError(`Store '${input.storeId}' not found`);
    }
    if (store.status === 'locked' || store.status === 'suspended') {
      throw new StoreLockedError(`Store '${input.storeId}' is ${store.status}`);
    }

    const outboxRes = await this.outboxService.ingestEvent(
      {
        type: EventType.APPROVAL_REQUIRED,
        source: EventSource.SYSTEM,
        idempotencyKey: `proposal-event:${idempotencyKey}`,
        payload: {
          storeId: input.storeId,
          workflowKey: 'khata-parsed',
          actionType: input.actionType,
          reason: `AI proposal (${input.actionType}) requires human-in-the-loop approval`,
          riskLevel: input.riskLevel || 'HIGH',
          amount: Number((input.payload as any)?.amount || (input.payload as any)?.transaction?.amount || 0),
          proposalPayload: input.payload,
        },
        metadata: {
          actorId: actor.id,
          actorRole: actor.role,
          requiresApproval: true,
        },
      },
      actor
    );

    const expiresAt = new Date(Date.now() + (input.expiresInMinutes ?? 15) * 60 * 1000);
    const proposal = await (this.prisma as any).approvalProposal.create({
      data: {
        storeId: input.storeId,
        actorId: actor.id,
        actorRole: actor.role,
        actionType: input.actionType,
        payload: input.payload as any,
        riskLevel: input.riskLevel || 'HIGH',
        requiredRoles: input.requiredRoles || ['super_admin', 'finance'],
        status: 'PENDING',
        idempotencyKey,
        checkpointId: outboxRes.approvalCheckpointId,
        expiresAt,
      },
    });

    return {
      proposal,
      duplicate: false,
      checkpointId: outboxRes.approvalCheckpointId,
      outboxId: outboxRes.outboxId,
    };
  }

  async listProposals(options: { storeId?: string; status?: string; limit?: number } = {}) {
    const take = Math.min(Math.max(options.limit || 50, 1), 200);
    const where: Record<string, any> = {};
    if (options.storeId) where.storeId = options.storeId;
    if (options.status) where.status = options.status;

    return (this.prisma as any).approvalProposal.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take,
    });
  }

  /**
   * Resolves a pending ApprovalProposal.
   * On APPROVED: atomically commits the proposed KhataLedgerEntry (when actionType
   * is ADD_LEDGER_ENTRY), resolves the linked ApprovalCheckpoint, releases the
   * WorkflowOutbox row for durable n8n delivery, and logs an audit record.
   */
  async resolveProposal(
    proposalId: string,
    decision: 'APPROVED' | 'REJECTED',
    actor: ActorContext,
    note?: string
  ) {
    if (!APPROVER_ROLES.includes(actor.role)) {
      throw new ForbiddenError(
        `Role '${actor.role}' is not authorized to resolve approval proposals`
      );
    }

    const proposal = await (this.prisma as any).approvalProposal.findUnique({
      where: { id: proposalId },
    });
    if (!proposal) {
      throw new NotFoundError(`Approval proposal '${proposalId}' not found`);
    }
    if (proposal.status !== 'PENDING') {
      throw new ConflictError(`Approval proposal '${proposalId}' is already ${proposal.status}`);
    }
    if (proposal.expiresAt && new Date() > new Date(proposal.expiresAt)) {
      await (this.prisma as any).approvalProposal.update({
        where: { id: proposalId },
        data: { status: 'EXPIRED' },
      });
      throw new ConflictError(`Approval proposal '${proposalId}' has expired`);
    }

    let committedEntry: any = null;
    if (decision === 'APPROVED' && proposal.actionType === 'ADD_LEDGER_ENTRY') {
      const p = (proposal.payload || {}) as Record<string, any>;
      const txPayload = p.transaction || p;
      const customerPhone = String(p.customerPhone || txPayload.customerPhone || txPayload.customer_phone || '');
      const amount = Number(txPayload.amount ?? p.amount ?? 0);
      const rawType = String(txPayload.type || txPayload.entry_type || txPayload.entryType || 'credit');
      const entryType: 'credit' | 'payment' | 'sale' =
        rawType === 'payment' || rawType === 'jama'
          ? 'payment'
          : rawType === 'sale'
            ? 'sale'
            : 'credit';

      if (customerPhone && Number.isFinite(amount) && amount > 0) {
        const ledgerRes = await this.recordLedgerEntry(
          {
            storeId: proposal.storeId,
            customerPhone,
            customerName: txPayload.customer_name || txPayload.customerName || p.customerName,
            entryType,
            amount,
            item: txPayload.items || txPayload.item || txPayload.notes,
            notes: note || txPayload.notes,
            source: 'AI',
            idempotencyKey: `proposal-commit:${proposal.id}`,
            metadata: { proposalId: proposal.id, approvedBy: actor.id },
          },
          actor
        );
        committedEntry = ledgerRes.entry;
      }
    }

    let checkpointResolution: any = null;
    if (proposal.checkpointId) {
      checkpointResolution = await this.outboxService.resolveApproval(
        proposal.checkpointId,
        decision,
        actor,
        note
      );
    }

    const updatedProposal = await (this.prisma as any).approvalProposal.update({
      where: { id: proposalId },
      data: {
        status: decision,
        committedEntryId: committedEntry?.id,
        resolvedBy: actor.id,
        resolvedRole: actor.role,
        resolutionNote: note,
        resolvedAt: new Date(),
      },
    });

    await this.outboxService.recordAudit({
      storeId: proposal.storeId,
      actorId: actor.id,
      actorRole: actor.role,
      action: `proposal:${decision.toLowerCase()}`,
      endpoint: `/api/v1/proposals/${proposalId}/${decision === 'APPROVED' ? 'approve' : 'reject'}`,
      outcome: 'ALLOWED',
      statusCode: 200,
      metadata: {
        proposalId,
        committedEntryId: committedEntry?.id,
        checkpointId: proposal.checkpointId,
        outboxId: checkpointResolution?.outbox?.id,
      },
    });

    return {
      proposal: updatedProposal,
      committedEntry,
      checkpoint: checkpointResolution?.checkpoint,
      outbox: checkpointResolution?.outbox,
    };
  }

  /**
   * Computes unified MRR, store count, total sales, and total udhaar directly
   * from PostgreSQL so mitra-os-web and dukaan-in-next show identical totals.
   */
  async getMrrSummary() {
    const stores = await (this.prisma.store as any).findMany({
      select: {
        id: true,
        status: true,
        totalSales: true,
        totalUdhaar: true,
        mrr: true,
      },
    });

    const totalStores = stores.length;
    const activeStores = stores.filter((s: any) => s.status === 'active').length;
    const totalSales = Math.round(
      stores.reduce((sum: number, s: any) => sum + Number(s.totalSales || 0), 0) * 100
    ) / 100;
    const totalUdhaar = Math.round(
      stores.reduce((sum: number, s: any) => sum + Number(s.totalUdhaar || 0), 0) * 100
    ) / 100;
    const totalMrr = Math.round(
      stores.reduce((sum: number, s: any) => sum + Number(s.mrr || 0), 0) * 100
    ) / 100;

    return {
      totalStores,
      activeStores,
      totalSales,
      totalUdhaar,
      totalMrr,
      currency: 'INR',
      computedAt: new Date().toISOString(),
    };
  }
}
