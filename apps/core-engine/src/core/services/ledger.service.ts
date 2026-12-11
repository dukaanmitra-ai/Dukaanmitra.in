import crypto from 'crypto';
import { PrismaClient } from '@prisma/client';
import { EventRouter } from '../events/event-router';
import { EventSource, EventType } from '../events/types';
import {
  AuthenticatedActor,
  FINANCIAL_SIGNOFF_ROLES,
} from '../../api/middleware/auth.middleware';

export type LedgerEntryType = 'sale' | 'udhaar' | 'credit' | 'payment' | 'adjustment';

export interface CanonicalLedgerEntry {
  id: string;
  idempotencyKey: string;
  storeId: string;
  customerId?: string | null;
  customerPhone?: string | null;
  customerName?: string | null;
  type: LedgerEntryType;
  amount: number;
  balanceAfter: number;
  items?: string | null;
  note?: string | null;
  source: string;
  approvalId?: string | null;
  actorId: string;
  actorRole: string;
  metadata?: Record<string, unknown> | null;
  createdAt: string;
}

export interface CanonicalApprovalRecord {
  id: string;
  idempotencyKey: string;
  storeId: string;
  actionType: string;
  targetId?: string | null;
  title: string;
  description?: string | null;
  payload?: Record<string, unknown> | null;
  outcome: 'APPROVED' | 'REJECTED' | 'EXECUTED';
  reviewerId: string;
  reviewerEmail?: string | null;
  reviewerRole: string;
  reviewedAt: string;
  ledgerEntryId?: string | null;
  eventId?: string | null;
  createdAt: string;
}

export interface CanonicalCustomerSummary {
  id: string;
  storeId: string;
  phone: string;
  name: string;
  balance: number;
  totalSales: number;
  totalOrders: number;
}

export interface StoreLedgerSnapshot {
  store: {
    id: string;
    name: string;
    totalSales: number;
    totalUdhaar: number;
  };
  entries: CanonicalLedgerEntry[];
  customers: CanonicalCustomerSummary[];
  approvals: CanonicalApprovalRecord[];
}

export interface CommitLedgerEntryInput {
  storeId: string;
  idempotencyKey: string;
  customerPhone?: string;
  customerName?: string;
  type: LedgerEntryType;
  amount: number;
  items?: string;
  note?: string;
  source?: string;
  approvalId?: string;
  metadata?: Record<string, unknown>;
}

export interface RecordApprovalInput {
  storeId: string;
  idempotencyKey: string;
  actionType: 'ALERT_ACTION' | 'BLAST_CAMPAIGN' | 'LEDGER_MUTATION' | 'KHATA_CORRECTION';
  targetId?: string;
  title: string;
  description?: string;
  outcome: 'APPROVED' | 'REJECTED' | 'EXECUTED';
  payload?: Record<string, unknown>;
  ledgerMutation?: Omit<CommitLedgerEntryInput, 'storeId' | 'idempotencyKey' | 'approvalId'>;
}

export class LedgerService {
  private memEntries = new Map<string, CanonicalLedgerEntry>();
  private memEntryByKey = new Map<string, string>();
  private memApprovals = new Map<string, CanonicalApprovalRecord>();
  private memApprovalByKey = new Map<string, string>();
  private memCustomers = new Map<string, CanonicalCustomerSummary>();

  constructor(
    private readonly prisma?: PrismaClient,
    private readonly eventRouter?: EventRouter
  ) {}

  private useDatabase(): boolean {
    return Boolean(this.prisma && process.env.DB_MODE !== 'memory' && process.env.DATABASE_URL);
  }

  private computeBalanceDelta(type: LedgerEntryType, amount: number): number {
    switch (type) {
      case 'udhaar':
      case 'credit':
        return amount;
      case 'payment':
        return -amount;
      case 'adjustment':
        return amount;
      case 'sale':
      default:
        return 0;
    }
  }

  private async ensureSignOff(actor: AuthenticatedActor, approvalId?: string): Promise<void> {
    if (FINANCIAL_SIGNOFF_ROLES.includes(actor.role)) {
      return;
    }
    if (!approvalId) {
      throw new Error(
        'Forbidden: financial ledger mutations require verified super_admin or finance sign-off'
      );
    }

    const approval = await this.getApprovalById(approvalId);
    if (
      !approval ||
      (approval.outcome !== 'APPROVED' && approval.outcome !== 'EXECUTED') ||
      !FINANCIAL_SIGNOFF_ROLES.includes(approval.reviewerRole as any)
    ) {
      throw new Error(
        `Forbidden: approval "${approvalId}" is not a verified super_admin/finance sign-off`
      );
    }
  }

  async getApprovalById(id: string): Promise<CanonicalApprovalRecord | null> {
    if (this.useDatabase()) {
      try {
        const rec = await this.prisma!.approvalRecord.findUnique({ where: { id } });
        if (!rec) return null;
        return {
          id: rec.id,
          idempotencyKey: rec.idempotencyKey,
          storeId: rec.storeId,
          actionType: rec.actionType,
          targetId: rec.targetId,
          title: rec.title,
          description: rec.description,
          payload: (rec.payload as Record<string, unknown> | null) ?? null,
          outcome: rec.outcome as CanonicalApprovalRecord['outcome'],
          reviewerId: rec.reviewerId,
          reviewerEmail: rec.reviewerEmail,
          reviewerRole: rec.reviewerRole,
          reviewedAt: rec.reviewedAt.toISOString(),
          ledgerEntryId: rec.ledgerEntryId,
          eventId: rec.eventId,
          createdAt: rec.createdAt.toISOString(),
        };
      } catch (_err) {
        // Fallback to memory store if DB unreachable
      }
    }
    return this.memApprovals.get(id) ?? null;
  }

  async commitLedgerEntry(
    actor: AuthenticatedActor,
    input: CommitLedgerEntryInput
  ): Promise<{ entry: CanonicalLedgerEntry; deduplicated: boolean }> {
    await this.ensureSignOff(actor, input.approvalId);

    const amount = Number(input.amount);
    if (!Number.isFinite(amount) || (input.type !== 'adjustment' && amount <= 0)) {
      throw new Error('Invalid ledger amount');
    }

    if (this.useDatabase()) {
      try {
        const existing = await this.prisma!.ledgerEntry.findUnique({
          where: { idempotencyKey: input.idempotencyKey },
        });
        if (existing) {
          return {
            entry: this.mapPrismaEntry(existing),
            deduplicated: true,
          };
        }

        // Ensure store exists
        await this.prisma!.store.upsert({
          where: { id: input.storeId },
          update: {},
          create: {
            id: input.storeId,
            name: input.storeId,
            phone: `store_${input.storeId}`,
          },
        });

        let customerId: string | undefined;
        let balanceAfter = 0;
        const delta = this.computeBalanceDelta(input.type, amount);

        if (input.customerPhone) {
          const customer = await this.prisma!.customer.upsert({
            where: { phone: input.customerPhone },
            update: {
              name: input.customerName || undefined,
              storeId: input.storeId,
              balance: { increment: delta },
              totalSales: input.type === 'sale' ? { increment: amount } : undefined,
              totalOrders: input.type === 'sale' ? { increment: 1 } : undefined,
              lastOrderAt: new Date(),
            },
            create: {
              storeId: input.storeId,
              phone: input.customerPhone,
              name: input.customerName || `Customer ${input.customerPhone.slice(-4)}`,
              balance: delta,
              totalSales: input.type === 'sale' ? amount : 0,
              totalOrders: input.type === 'sale' ? 1 : 0,
              lastOrderAt: new Date(),
            },
          });
          customerId = customer.id;
          balanceAfter = customer.balance;
        }

        const created = await this.prisma!.ledgerEntry.create({
          data: {
            idempotencyKey: input.idempotencyKey,
            storeId: input.storeId,
            customerId,
            customerPhone: input.customerPhone,
            customerName: input.customerName,
            type: input.type,
            amount,
            balanceAfter,
            items: input.items,
            note: input.note,
            source: input.source || 'SYSTEM',
            approvalId: input.approvalId,
            actorId: actor.uid,
            actorRole: actor.role,
            metadata: (input.metadata ?? {}) as any,
          },
        });

        const mapped = this.mapPrismaEntry(created);
        await this.emitLedgerEvent(mapped);
        return { entry: mapped, deduplicated: false };
      } catch (err: any) {
        if (err?.code === 'P2002') {
          const existing = await this.prisma!.ledgerEntry.findUnique({
            where: { idempotencyKey: input.idempotencyKey },
          });
          if (existing) {
            return { entry: this.mapPrismaEntry(existing), deduplicated: true };
          }
        }
        // Fallback to in-memory store when DB is not connected in local/test runs
      }
    }

    const existingId = this.memEntryByKey.get(input.idempotencyKey);
    if (existingId && this.memEntries.has(existingId)) {
      return { entry: this.memEntries.get(existingId)!, deduplicated: true };
    }

    const delta = this.computeBalanceDelta(input.type, amount);
    let customerId: string | null = null;
    let balanceAfter = 0;

    if (input.customerPhone) {
      const custKey = `${input.storeId}:${input.customerPhone}`;
      const existingCust = this.memCustomers.get(custKey) || {
        id: `cust_${crypto.randomBytes(4).toString('hex')}`,
        storeId: input.storeId,
        phone: input.customerPhone,
        name: input.customerName || `Customer ${input.customerPhone.slice(-4)}`,
        balance: 0,
        totalSales: 0,
        totalOrders: 0,
      };
      existingCust.balance += delta;
      if (input.type === 'sale') {
        existingCust.totalSales += amount;
        existingCust.totalOrders += 1;
      }
      if (input.customerName) existingCust.name = input.customerName;
      this.memCustomers.set(custKey, existingCust);
      customerId = existingCust.id;
      balanceAfter = existingCust.balance;
    }

    const entry: CanonicalLedgerEntry = {
      id: `led_${crypto.randomBytes(6).toString('hex')}`,
      idempotencyKey: input.idempotencyKey,
      storeId: input.storeId,
      customerId,
      customerPhone: input.customerPhone ?? null,
      customerName: input.customerName ?? null,
      type: input.type,
      amount,
      balanceAfter,
      items: input.items ?? null,
      note: input.note ?? null,
      source: input.source || 'SYSTEM',
      approvalId: input.approvalId ?? null,
      actorId: actor.uid,
      actorRole: actor.role,
      metadata: input.metadata ?? null,
      createdAt: new Date().toISOString(),
    };

    this.memEntries.set(entry.id, entry);
    this.memEntryByKey.set(entry.idempotencyKey, entry.id);

    await this.emitLedgerEvent(entry);
    return { entry, deduplicated: false };
  }

  async recordApproval(
    actor: AuthenticatedActor,
    input: RecordApprovalInput
  ): Promise<{
    approval: CanonicalApprovalRecord;
    ledgerEntry?: CanonicalLedgerEntry;
    deduplicated: boolean;
  }> {
    if (!FINANCIAL_SIGNOFF_ROLES.includes(actor.role)) {
      throw new Error(
        `Forbidden: role "${actor.role}" cannot record approvals; requires super_admin or finance`
      );
    }

    if (this.useDatabase()) {
      try {
        const existing = await this.prisma!.approvalRecord.findUnique({
          where: { idempotencyKey: input.idempotencyKey },
        });
        if (existing) {
          return {
            approval: {
              id: existing.id,
              idempotencyKey: existing.idempotencyKey,
              storeId: existing.storeId,
              actionType: existing.actionType,
              targetId: existing.targetId,
              title: existing.title,
              description: existing.description,
              payload: (existing.payload as Record<string, unknown> | null) ?? null,
              outcome: existing.outcome as CanonicalApprovalRecord['outcome'],
              reviewerId: existing.reviewerId,
              reviewerEmail: existing.reviewerEmail,
              reviewerRole: existing.reviewerRole,
              reviewedAt: existing.reviewedAt.toISOString(),
              ledgerEntryId: existing.ledgerEntryId,
              eventId: existing.eventId,
              createdAt: existing.createdAt.toISOString(),
            },
            deduplicated: true,
          };
        }
      } catch (_err) {
        // Fall through to memory check
      }
    }

    const existingId = this.memApprovalByKey.get(input.idempotencyKey);
    if (existingId && this.memApprovals.has(existingId)) {
      return { approval: this.memApprovals.get(existingId)!, deduplicated: true };
    }

    const nowIso = new Date().toISOString();
    const approvalId = `apr_${crypto.randomBytes(6).toString('hex')}`;
    let committedLedgerEntry: CanonicalLedgerEntry | undefined;

    if (
      input.ledgerMutation &&
      (input.outcome === 'APPROVED' || input.outcome === 'EXECUTED')
    ) {
      const result = await this.commitLedgerEntry(actor, {
        ...input.ledgerMutation,
        storeId: input.storeId,
        idempotencyKey: `${input.idempotencyKey}:ledger`,
        approvalId,
      });
      committedLedgerEntry = result.entry;
    }

    let eventId: string | null = null;
    if (this.eventRouter) {
      const savedEvt = await this.eventRouter.route({
        idempotencyKey: `${input.idempotencyKey}:approval_event`,
        type: EventType.APPROVAL_RECORDED,
        source: EventSource.MITRA_OS,
        payload: {
          approvalId,
          storeId: input.storeId,
          actionType: input.actionType,
          targetId: input.targetId,
          title: input.title,
          outcome: input.outcome,
          reviewerId: actor.uid,
          reviewerEmail: actor.email,
          reviewerRole: actor.role,
          reviewedAt: nowIso,
          ledgerEntryId: committedLedgerEntry?.id ?? null,
        },
      });
      eventId = savedEvt.id ?? null;
    }

    if (this.useDatabase()) {
      try {
        await this.prisma!.store.upsert({
          where: { id: input.storeId },
          update: {},
          create: {
            id: input.storeId,
            name: input.storeId,
            phone: `store_${input.storeId}`,
          },
        });

        const created = await this.prisma!.approvalRecord.create({
          data: {
            id: approvalId,
            idempotencyKey: input.idempotencyKey,
            storeId: input.storeId,
            actionType: input.actionType,
            targetId: input.targetId,
            title: input.title,
            description: input.description,
            payload: (input.payload ?? {}) as any,
            outcome: input.outcome,
            reviewerId: actor.uid,
            reviewerEmail: actor.email,
            reviewerRole: actor.role,
            reviewedAt: new Date(nowIso),
            ledgerEntryId: committedLedgerEntry?.id,
            eventId,
          },
        });

        return {
          approval: {
            id: created.id,
            idempotencyKey: created.idempotencyKey,
            storeId: created.storeId,
            actionType: created.actionType,
            targetId: created.targetId,
            title: created.title,
            description: created.description,
            payload: (created.payload as Record<string, unknown> | null) ?? null,
            outcome: created.outcome as CanonicalApprovalRecord['outcome'],
            reviewerId: created.reviewerId,
            reviewerEmail: created.reviewerEmail,
            reviewerRole: created.reviewerRole,
            reviewedAt: created.reviewedAt.toISOString(),
            ledgerEntryId: created.ledgerEntryId,
            eventId: created.eventId,
            createdAt: created.createdAt.toISOString(),
          },
          ledgerEntry: committedLedgerEntry,
          deduplicated: false,
        };
      } catch (_err) {
        // Fallback to memory store
      }
    }

    const record: CanonicalApprovalRecord = {
      id: approvalId,
      idempotencyKey: input.idempotencyKey,
      storeId: input.storeId,
      actionType: input.actionType,
      targetId: input.targetId ?? null,
      title: input.title,
      description: input.description ?? null,
      payload: input.payload ?? null,
      outcome: input.outcome,
      reviewerId: actor.uid,
      reviewerEmail: actor.email ?? null,
      reviewerRole: actor.role,
      reviewedAt: nowIso,
      ledgerEntryId: committedLedgerEntry?.id ?? null,
      eventId,
      createdAt: nowIso,
    };

    this.memApprovals.set(record.id, record);
    this.memApprovalByKey.set(record.idempotencyKey, record.id);

    return { approval: record, ledgerEntry: committedLedgerEntry, deduplicated: false };
  }

  async getStoreSnapshot(storeId: string): Promise<StoreLedgerSnapshot> {
    if (this.useDatabase()) {
      try {
        const [store, entries, customers, approvals] = await Promise.all([
          this.prisma!.store.findUnique({ where: { id: storeId } }),
          this.prisma!.ledgerEntry.findMany({
            where: { storeId },
            orderBy: { createdAt: 'desc' },
            take: 100,
          }),
          this.prisma!.customer.findMany({
            where: { storeId },
            orderBy: { balance: 'desc' },
            take: 100,
          }),
          this.prisma!.approvalRecord.findMany({
            where: { storeId },
            orderBy: { createdAt: 'desc' },
            take: 50,
          }),
        ]);

        const mappedEntries = entries.map((e) => this.mapPrismaEntry(e));
        const mappedCustomers: CanonicalCustomerSummary[] = customers.map((c) => ({
          id: c.id,
          storeId: c.storeId || storeId,
          phone: c.phone,
          name: c.name || `Customer ${c.phone.slice(-4)}`,
          balance: c.balance,
          totalSales: c.totalSales,
          totalOrders: c.totalOrders,
        }));
        const mappedApprovals: CanonicalApprovalRecord[] = approvals.map((a) => ({
          id: a.id,
          idempotencyKey: a.idempotencyKey,
          storeId: a.storeId,
          actionType: a.actionType,
          targetId: a.targetId,
          title: a.title,
          description: a.description,
          payload: (a.payload as Record<string, unknown> | null) ?? null,
          outcome: a.outcome as CanonicalApprovalRecord['outcome'],
          reviewerId: a.reviewerId,
          reviewerEmail: a.reviewerEmail,
          reviewerRole: a.reviewerRole,
          reviewedAt: a.reviewedAt.toISOString(),
          ledgerEntryId: a.ledgerEntryId,
          eventId: a.eventId,
          createdAt: a.createdAt.toISOString(),
        }));

        const totalSales = mappedEntries
          .filter((e) => e.type === 'sale')
          .reduce((sum, e) => sum + e.amount, 0);
        const totalUdhaar = mappedCustomers
          .filter((c) => c.balance > 0)
          .reduce((sum, c) => sum + c.balance, 0);

        return {
          store: {
            id: store?.id || storeId,
            name: store?.name || storeId,
            totalSales,
            totalUdhaar,
          },
          entries: mappedEntries,
          customers: mappedCustomers,
          approvals: mappedApprovals,
        };
      } catch (_err) {
        // Fallback to memory store
      }
    }

    const entries = Array.from(this.memEntries.values())
      .filter((e) => e.storeId === storeId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const customers = Array.from(this.memCustomers.values())
      .filter((c) => c.storeId === storeId)
      .sort((a, b) => b.balance - a.balance);
    const approvals = Array.from(this.memApprovals.values())
      .filter((a) => a.storeId === storeId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const totalSales = entries
      .filter((e) => e.type === 'sale')
      .reduce((sum, e) => sum + e.amount, 0);
    const totalUdhaar = customers
      .filter((c) => c.balance > 0)
      .reduce((sum, c) => sum + c.balance, 0);

    return {
      store: {
        id: storeId,
        name: storeId,
        totalSales,
        totalUdhaar,
      },
      entries,
      customers,
      approvals,
    };
  }

  private async emitLedgerEvent(entry: CanonicalLedgerEntry): Promise<void> {
    if (!this.eventRouter) return;
    await this.eventRouter.route({
      idempotencyKey: `${entry.idempotencyKey}:ledger_event`,
      type: EventType.LEDGER_ENTRY_COMMITTED,
      source: (Object.values(EventSource).includes(entry.source as EventSource)
        ? entry.source
        : EventSource.SYSTEM) as EventSource,
      payload: {
        ledgerEntryId: entry.id,
        storeId: entry.storeId,
        customerPhone: entry.customerPhone,
        type: entry.type,
        amount: entry.amount,
        balanceAfter: entry.balanceAfter,
        approvalId: entry.approvalId,
        actorId: entry.actorId,
        actorRole: entry.actorRole,
      },
    });
  }

  private mapPrismaEntry(rec: any): CanonicalLedgerEntry {
    return {
      id: rec.id,
      idempotencyKey: rec.idempotencyKey,
      storeId: rec.storeId,
      customerId: rec.customerId,
      customerPhone: rec.customerPhone,
      customerName: rec.customerName,
      type: rec.type as LedgerEntryType,
      amount: rec.amount,
      balanceAfter: rec.balanceAfter,
      items: rec.items,
      note: rec.note,
      source: rec.source,
      approvalId: rec.approvalId,
      actorId: rec.actorId,
      actorRole: rec.actorRole,
      metadata: (rec.metadata as Record<string, unknown> | null) ?? null,
      createdAt: rec.createdAt instanceof Date ? rec.createdAt.toISOString() : String(rec.createdAt),
    };
  }
}
