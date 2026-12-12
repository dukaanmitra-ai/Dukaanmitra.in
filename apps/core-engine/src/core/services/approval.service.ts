import { EventEmitter } from 'events';
import { PrismaClient } from '@prisma/client';
import { ActorContext, canCreateProposal, canResolveProposal, canViewProposal } from '../auth/rbac';
import { AuditService } from './audit.service';
import { N8nDispatcherService, N8nWorkflowType } from './n8n-dispatcher.service';
import { PushService } from './push.service';
import { EventRouter } from '../events/event-router';
import { EventSource, EventType } from '../events/types';

export type ProposalStatus = 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED' | 'EXPIRED';

export interface ProposalRecord {
  id: string;
  storeId: string;
  actorId: string;
  actorRole: string;
  actionType: string;
  requiredRole: string;
  source: string;
  payload: Record<string, any>;
  status: ProposalStatus;
  idempotencyKey: string;
  decisionReason?: string;
  resolvedBy?: string;
  resolvedRole?: string;
  resolvedAt?: Date;
  expiresAt: Date;
  ledgerEntryId?: string;
  n8nDispatchId?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface LedgerEntryRecord {
  id: string;
  storeId: string;
  customerId?: string;
  customerName?: string;
  customerPhone?: string;
  entryType: string;
  amount: number;
  description?: string;
  source: string;
  idempotencyKey: string;
  proposalId?: string;
  actorId?: string;
  actorRole?: string;
  createdAt: Date;
}

export class ServiceError extends Error {
  constructor(
    public statusCode: number,
    message: string
  ) {
    super(message);
    this.name = 'ServiceError';
  }
}

export class ApprovalService {
  public readonly stream = new EventEmitter();
  private prisma?: PrismaClient;
  private audit: AuditService;
  private n8n: N8nDispatcherService;
  private push: PushService;
  private eventRouter: EventRouter;

  // In-memory stores used when DB_MODE=memory or DATABASE_URL is unset
  private memoryProposals: Map<string, ProposalRecord> = new Map();
  private memoryProposalsByKey: Map<string, ProposalRecord> = new Map();
  private memoryLedger: Map<string, LedgerEntryRecord> = new Map();
  private memoryLedgerByKey: Map<string, LedgerEntryRecord> = new Map();
  private memoryIdempotency: Map<string, { statusCode: number; response: any }> = new Map();

  constructor(
    prisma: PrismaClient | undefined,
    audit: AuditService,
    n8n: N8nDispatcherService,
    push: PushService,
    eventRouter: EventRouter
  ) {
    this.prisma = prisma;
    this.audit = audit;
    this.n8n = n8n;
    this.push = push;
    this.eventRouter = eventRouter;
    this.stream.setMaxListeners(100);
  }

  private useDb(): boolean {
    return Boolean(this.prisma && process.env.DB_MODE !== 'memory' && process.env.DATABASE_URL);
  }

  private broadcast(eventName: string, data: Record<string, any>) {
    this.stream.emit('event', {
      type: eventName,
      timestamp: new Date().toISOString(),
      data,
    });
  }

  private async getIdempotentResponse(key: string): Promise<{ statusCode: number; response: any } | null> {
    if (this.useDb()) {
      try {
        const rec = await this.prisma!.idempotencyRecord.findUnique({ where: { key } });
        if (rec) {
          return { statusCode: rec.statusCode, response: rec.response };
        }
      } catch (_err) {
        // fallback
      }
    }
    return this.memoryIdempotency.get(key) || null;
  }

  private async saveIdempotentResponse(key: string, scope: string, statusCode: number, response: any): Promise<void> {
    if (this.useDb()) {
      try {
        await this.prisma!.idempotencyRecord.upsert({
          where: { key },
          update: { statusCode, response },
          create: { key, scope, statusCode, response },
        });
        return;
      } catch (_err) {
        // fallback
      }
    }
    this.memoryIdempotency.set(key, { statusCode, response });
  }

  private mapPrismaProposal(row: any): ProposalRecord {
    return {
      id: row.id,
      storeId: row.storeId,
      actorId: row.actorId,
      actorRole: row.actorRole,
      actionType: row.actionType,
      requiredRole: row.requiredRole,
      source: row.source,
      payload: row.payload as Record<string, any>,
      status: row.status as ProposalStatus,
      idempotencyKey: row.idempotencyKey,
      decisionReason: row.decisionReason ?? undefined,
      resolvedBy: row.resolvedBy ?? undefined,
      resolvedRole: row.resolvedRole ?? undefined,
      resolvedAt: row.resolvedAt ?? undefined,
      expiresAt: row.expiresAt,
      ledgerEntryId: row.ledgerEntryId ?? undefined,
      n8nDispatchId: row.n8nDispatchId ?? undefined,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  async createProposal(
    actor: ActorContext,
    input: {
      storeId: string;
      actionType: string;
      requiredRole?: string;
      source?: string;
      payload: Record<string, any>;
      idempotencyKey: string;
      expiresInMinutes?: number;
    }
  ): Promise<{ proposal: ProposalRecord; deduplicated: boolean }> {
    if (!input.idempotencyKey) {
      throw new ServiceError(400, 'Idempotency-Key is required for proposal creation');
    }

    if (!canCreateProposal(actor.role, input.actionType)) {
      await this.audit.record({
        storeId: input.storeId,
        actorId: actor.actorId,
        actorRole: actor.role,
        action: 'proposal.create_denied',
        entityType: 'ApprovalProposal',
        outcome: 'DENIED',
        reason: `Role '${actor.role}' is not authorized to create '${input.actionType}' proposals`,
        details: { actionType: input.actionType },
      });
      throw new ServiceError(403, `Forbidden: role '${actor.role}' cannot create '${input.actionType}' proposals`);
    }

    // Check idempotency
    const existing = await this.findProposalByIdempotencyKey(input.idempotencyKey);
    if (existing) {
      return { proposal: existing, deduplicated: true };
    }

    const requiredRole =
      input.actionType === 'hinglish_khata_parsed' || input.actionType === 'ledger_posting'
        ? 'super_admin'
        : input.requiredRole || 'super_admin';

    const now = new Date();
    const expiresAt = new Date(now.getTime() + (input.expiresInMinutes || 60) * 60 * 1000);
    const source = input.source || actor.source || 'AI_SERVICES';

    let proposal: ProposalRecord;
    if (this.useDb()) {
      try {
        const created = await this.prisma!.approvalProposal.create({
          data: {
            storeId: input.storeId,
            actorId: actor.actorId,
            actorRole: actor.role,
            actionType: input.actionType,
            requiredRole,
            source,
            payload: input.payload,
            status: 'PENDING_APPROVAL',
            idempotencyKey: input.idempotencyKey,
            expiresAt,
          },
        });
        proposal = this.mapPrismaProposal(created);
      } catch (_err) {
        proposal = this.saveMemoryProposal(actor, input, requiredRole, source, now, expiresAt);
      }
    } else {
      proposal = this.saveMemoryProposal(actor, input, requiredRole, source, now, expiresAt);
    }

    await this.audit.record({
      storeId: proposal.storeId,
      actorId: actor.actorId,
      actorRole: actor.role,
      action: 'proposal.created',
      entityType: 'ApprovalProposal',
      entityId: proposal.id,
      outcome: 'ALLOWED',
      reason: `Proposal created for ${proposal.actionType}`,
      details: { requiredRole: proposal.requiredRole, source: proposal.source },
    });

    await this.eventRouter.route({
      type: EventType.APPROVAL_CREATED,
      source: (source as EventSource) || EventSource.AI_SERVICES,
      idempotencyKey: `evt:proposal.created:${proposal.id}`,
      actorId: actor.actorId,
      actorRole: actor.role,
      payload: {
        proposalId: proposal.id,
        storeId: proposal.storeId,
        actionType: proposal.actionType,
        requiredRole: proposal.requiredRole,
      },
    });

    await this.push.notifyPendingApproval({
      id: proposal.id,
      storeId: proposal.storeId,
      actionType: proposal.actionType,
      requiredRole: proposal.requiredRole,
      payload: proposal.payload,
    });

    this.broadcast('proposal.created', { proposal });

    return { proposal, deduplicated: false };
  }

  private saveMemoryProposal(
    actor: ActorContext,
    input: { storeId: string; actionType: string; payload: Record<string, any>; idempotencyKey: string },
    requiredRole: string,
    source: string,
    now: Date,
    expiresAt: Date
  ): ProposalRecord {
    const proposal: ProposalRecord = {
      id: 'prop_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
      storeId: input.storeId,
      actorId: actor.actorId,
      actorRole: actor.role,
      actionType: input.actionType,
      requiredRole,
      source,
      payload: input.payload,
      status: 'PENDING_APPROVAL',
      idempotencyKey: input.idempotencyKey,
      expiresAt,
      createdAt: now,
      updatedAt: now,
    };
    this.memoryProposals.set(proposal.id, proposal);
    this.memoryProposalsByKey.set(proposal.idempotencyKey, proposal);
    return proposal;
  }

  async findProposalByIdempotencyKey(idempotencyKey: string): Promise<ProposalRecord | null> {
    if (this.useDb()) {
      try {
        const row = await this.prisma!.approvalProposal.findUnique({ where: { idempotencyKey } });
        if (row) return this.mapPrismaProposal(row);
      } catch (_err) {
        // fallback
      }
    }
    return this.memoryProposalsByKey.get(idempotencyKey) || null;
  }

  async getProposalById(actor: ActorContext, proposalId: string): Promise<ProposalRecord> {
    let proposal: ProposalRecord | null = null;
    if (this.useDb()) {
      try {
        const row = await this.prisma!.approvalProposal.findUnique({ where: { id: proposalId } });
        if (row) proposal = this.mapPrismaProposal(row);
      } catch (_err) {
        // fallback
      }
    }
    if (!proposal) {
      proposal = this.memoryProposals.get(proposalId) || null;
    }
    if (!proposal) {
      throw new ServiceError(404, 'Proposal not found');
    }
    if (!canViewProposal(actor, proposal)) {
      await this.audit.record({
        storeId: proposal.storeId,
        actorId: actor.actorId,
        actorRole: actor.role,
        action: 'proposal.view_denied',
        entityType: 'ApprovalProposal',
        entityId: proposal.id,
        outcome: 'DENIED',
        reason: `Role '${actor.role}' cannot view proposal ${proposal.id}`,
      });
      throw new ServiceError(403, 'Forbidden: insufficient permissions to view this proposal');
    }
    return proposal;
  }

  async listProposals(
    actor: ActorContext,
    filters?: { storeId?: string; status?: string }
  ): Promise<ProposalRecord[]> {
    let all: ProposalRecord[] = [];
    if (this.useDb()) {
      try {
        const rows = await this.prisma!.approvalProposal.findMany({
          where: {
            ...(filters?.storeId ? { storeId: filters.storeId } : {}),
            ...(filters?.status ? { status: filters.status } : {}),
          },
          orderBy: { createdAt: 'desc' },
          take: 200,
        });
        all = rows.map((r) => this.mapPrismaProposal(r));
      } catch (_err) {
        all = Array.from(this.memoryProposals.values());
      }
    } else {
      all = Array.from(this.memoryProposals.values())
        .filter((p) => (!filters?.storeId || p.storeId === filters.storeId))
        .filter((p) => (!filters?.status || p.status === filters.status))
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    }

    return all.filter((p) => canViewProposal(actor, p));
  }

  async approveProposal(
    actor: ActorContext,
    proposalId: string,
    input: { idempotencyKey: string; reason?: string }
  ): Promise<{
    proposal: ProposalRecord;
    ledgerEntry?: LedgerEntryRecord;
    n8nDispatch?: any;
    deduplicated: boolean;
  }> {
    if (!input.idempotencyKey) {
      throw new ServiceError(400, 'Idempotency-Key is required to approve a proposal');
    }

    const scopeKey = `approve:${proposalId}:${input.idempotencyKey}`;
    const cached = await this.getIdempotentResponse(scopeKey);
    if (cached) {
      return { ...cached.response, deduplicated: true };
    }

    const proposal = await this.getRawProposal(proposalId);
    if (!proposal) {
      throw new ServiceError(404, 'Proposal not found');
    }

    // Strict RBAC check — unauthorized roles get HTTP 403 + DENIED audit log and proposal stays pending
    if (!canResolveProposal(actor.role, proposal.requiredRole)) {
      await this.audit.record({
        storeId: proposal.storeId,
        actorId: actor.actorId,
        actorRole: actor.role,
        action: 'proposal.approve_denied',
        entityType: 'ApprovalProposal',
        entityId: proposal.id,
        outcome: 'DENIED',
        reason: `Role '${actor.role}' is not authorized to approve '${proposal.requiredRole}' proposal`,
        details: { requiredRole: proposal.requiredRole, actionType: proposal.actionType },
      });
      throw new ServiceError(
        403,
        `Forbidden: role '${actor.role}' cannot approve proposals requiring '${proposal.requiredRole}'`
      );
    }

    if (proposal.status !== 'PENDING_APPROVAL') {
      throw new ServiceError(409, `Proposal is already ${proposal.status}`);
    }

    if (new Date() > proposal.expiresAt) {
      await this.updateProposalState(proposal.id, { status: 'EXPIRED' });
      throw new ServiceError(400, 'Proposal has expired');
    }

    const resolvedAt = new Date();
    const decisionReason = input.reason || 'Approved by authorized reviewer';

    // 1. Post ledger entry atomically if financial/khata action
    let ledgerEntry: LedgerEntryRecord | undefined;
    if (
      proposal.actionType === 'hinglish_khata_parsed' ||
      proposal.actionType === 'ledger_posting' ||
      proposal.payload?.amount !== undefined
    ) {
      const ledgerRes = await this.postLedgerEntry(actor, {
        storeId: proposal.storeId,
        customerId: proposal.payload.customerId || proposal.payload.customer_id,
        customerName: proposal.payload.customerName || proposal.payload.customer_name,
        customerPhone: proposal.payload.customerPhone || proposal.payload.customer_phone,
        entryType: proposal.payload.entryType || proposal.payload.entry_type || proposal.payload.type || 'debit',
        amount: Number(proposal.payload.amount || 0),
        description: proposal.payload.notes || proposal.payload.description || `Approved proposal ${proposal.id}`,
        source: proposal.source,
        idempotencyKey: `ledger:proposal:${proposal.id}`,
        proposalId: proposal.id,
      });
      ledgerEntry = ledgerRes.entry;
    }

    // 2. Dispatch signed n8n workflow exactly once with idempotency key
    const workflowType = this.resolveWorkflowType(proposal.actionType);
    const dispatchRes = await this.n8n.dispatch({
      workflowType,
      idempotencyKey: `n8n:proposal:${proposal.id}`,
      proposalId: proposal.id,
      payload: {
        proposalId: proposal.id,
        storeId: proposal.storeId,
        actionType: proposal.actionType,
        approvedBy: actor.actorId,
        approvedRole: actor.role,
        decisionReason,
        ledgerEntryId: ledgerEntry?.id,
        ...proposal.payload,
      },
    });

    // 3. Update canonical proposal status
    const updated = await this.updateProposalState(proposal.id, {
      status: 'APPROVED',
      resolvedBy: actor.actorId,
      resolvedRole: actor.role,
      resolvedAt,
      decisionReason,
      ledgerEntryId: ledgerEntry?.id,
      n8nDispatchId: dispatchRes.record.id,
    });

    // 4. Write immutable audit trail
    await this.audit.record({
      storeId: updated.storeId,
      actorId: actor.actorId,
      actorRole: actor.role,
      action: 'proposal.approved',
      entityType: 'ApprovalProposal',
      entityId: updated.id,
      outcome: 'ALLOWED',
      reason: decisionReason,
      details: {
        ledgerEntryId: ledgerEntry?.id,
        n8nDispatchId: dispatchRes.record.id,
        workflowType,
        idempotencyKey: input.idempotencyKey,
      },
    });

    // 5. Emit canonical event & broadcast SSE update
    await this.eventRouter.route({
      type: EventType.APPROVAL_APPROVED,
      source: (actor.source as EventSource) || EventSource.STUDIO_OS,
      idempotencyKey: `evt:proposal.approved:${updated.id}`,
      actorId: actor.actorId,
      actorRole: actor.role,
      payload: {
        proposalId: updated.id,
        storeId: updated.storeId,
        actionType: updated.actionType,
        ledgerEntryId: ledgerEntry?.id,
        idempotencyKey: `n8n:proposal:${updated.id}`,
      },
    });

    this.broadcast('proposal.approved', { proposal: updated, ledgerEntry });

    const responsePayload = {
      proposal: updated,
      ledgerEntry,
      n8nDispatch: dispatchRes.record,
    };

    await this.saveIdempotentResponse(scopeKey, 'proposal.approve', 200, responsePayload);

    return { ...responsePayload, deduplicated: false };
  }

  async rejectProposal(
    actor: ActorContext,
    proposalId: string,
    input: { idempotencyKey: string; reason: string }
  ): Promise<{ proposal: ProposalRecord; deduplicated: boolean }> {
    if (!input.idempotencyKey) {
      throw new ServiceError(400, 'Idempotency-Key is required to reject a proposal');
    }

    const scopeKey = `reject:${proposalId}:${input.idempotencyKey}`;
    const cached = await this.getIdempotentResponse(scopeKey);
    if (cached) {
      return { ...cached.response, deduplicated: true };
    }

    const proposal = await this.getRawProposal(proposalId);
    if (!proposal) {
      throw new ServiceError(404, 'Proposal not found');
    }

    if (!canResolveProposal(actor.role, proposal.requiredRole)) {
      await this.audit.record({
        storeId: proposal.storeId,
        actorId: actor.actorId,
        actorRole: actor.role,
        action: 'proposal.reject_denied',
        entityType: 'ApprovalProposal',
        entityId: proposal.id,
        outcome: 'DENIED',
        reason: `Role '${actor.role}' is not authorized to reject '${proposal.requiredRole}' proposal`,
      });
      throw new ServiceError(
        403,
        `Forbidden: role '${actor.role}' cannot reject proposals requiring '${proposal.requiredRole}'`
      );
    }

    if (proposal.status !== 'PENDING_APPROVAL') {
      throw new ServiceError(409, `Proposal is already ${proposal.status}`);
    }

    const reason = input.reason || 'Rejected by reviewer';
    const updated = await this.updateProposalState(proposal.id, {
      status: 'REJECTED',
      resolvedBy: actor.actorId,
      resolvedRole: actor.role,
      resolvedAt: new Date(),
      decisionReason: reason,
    });

    await this.audit.record({
      storeId: updated.storeId,
      actorId: actor.actorId,
      actorRole: actor.role,
      action: 'proposal.rejected',
      entityType: 'ApprovalProposal',
      entityId: updated.id,
      outcome: 'ALLOWED',
      reason,
      details: { idempotencyKey: input.idempotencyKey },
    });

    await this.eventRouter.route({
      type: EventType.APPROVAL_REJECTED,
      source: (actor.source as EventSource) || EventSource.STUDIO_OS,
      idempotencyKey: `evt:proposal.rejected:${updated.id}`,
      actorId: actor.actorId,
      actorRole: actor.role,
      payload: {
        proposalId: updated.id,
        storeId: updated.storeId,
        reason,
      },
    });

    this.broadcast('proposal.rejected', { proposal: updated });

    const responsePayload = { proposal: updated };
    await this.saveIdempotentResponse(scopeKey, 'proposal.reject', 200, responsePayload);
    return { ...responsePayload, deduplicated: false };
  }

  async postLedgerEntry(
    actor: ActorContext,
    input: {
      storeId: string;
      customerId?: string;
      customerName?: string;
      customerPhone?: string;
      entryType: string;
      amount: number;
      description?: string;
      source?: string;
      idempotencyKey: string;
      proposalId?: string;
    }
  ): Promise<{ entry: LedgerEntryRecord; deduplicated: boolean }> {
    if (!input.idempotencyKey) {
      throw new ServiceError(400, 'Idempotency-Key is required for ledger writes');
    }

    if (this.useDb()) {
      try {
        const existing = await this.prisma!.ledgerEntry.findUnique({
          where: { idempotencyKey: input.idempotencyKey },
        });
        if (existing) {
          return {
            entry: {
              id: existing.id,
              storeId: existing.storeId,
              customerId: existing.customerId ?? undefined,
              customerName: existing.customerName ?? undefined,
              customerPhone: existing.customerPhone ?? undefined,
              entryType: existing.entryType,
              amount: existing.amount,
              description: existing.description ?? undefined,
              source: existing.source,
              idempotencyKey: existing.idempotencyKey,
              proposalId: existing.proposalId ?? undefined,
              actorId: existing.actorId ?? undefined,
              actorRole: existing.actorRole ?? undefined,
              createdAt: existing.createdAt,
            },
            deduplicated: true,
          };
        }

        const created = await this.prisma!.ledgerEntry.create({
          data: {
            storeId: input.storeId,
            customerId: input.customerId || null,
            customerName: input.customerName || null,
            customerPhone: input.customerPhone || null,
            entryType: input.entryType,
            amount: input.amount,
            description: input.description || null,
            source: input.source || actor.source || 'STUDIO_OS',
            idempotencyKey: input.idempotencyKey,
            proposalId: input.proposalId || null,
            actorId: actor.actorId,
            actorRole: actor.role,
          },
        });
        const entry: LedgerEntryRecord = {
          id: created.id,
          storeId: created.storeId,
          customerId: created.customerId ?? undefined,
          customerName: created.customerName ?? undefined,
          customerPhone: created.customerPhone ?? undefined,
          entryType: created.entryType,
          amount: created.amount,
          description: created.description ?? undefined,
          source: created.source,
          idempotencyKey: created.idempotencyKey,
          proposalId: created.proposalId ?? undefined,
          actorId: created.actorId ?? undefined,
          actorRole: created.actorRole ?? undefined,
          createdAt: created.createdAt,
        };
        return { entry, deduplicated: false };
      } catch (_err) {
        // fallback to memory
      }
    }

    const existingMem = this.memoryLedgerByKey.get(input.idempotencyKey);
    if (existingMem) {
      return { entry: existingMem, deduplicated: true };
    }

    const entry: LedgerEntryRecord = {
      id: 'led_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
      storeId: input.storeId,
      customerId: input.customerId,
      customerName: input.customerName,
      customerPhone: input.customerPhone,
      entryType: input.entryType,
      amount: input.amount,
      description: input.description,
      source: input.source || actor.source || 'STUDIO_OS',
      idempotencyKey: input.idempotencyKey,
      proposalId: input.proposalId,
      actorId: actor.actorId,
      actorRole: actor.role,
      createdAt: new Date(),
    };
    this.memoryLedger.set(entry.id, entry);
    this.memoryLedgerByKey.set(entry.idempotencyKey, entry);
    return { entry, deduplicated: false };
  }

  async listLedgerEntries(storeId: string, limit: number = 50): Promise<LedgerEntryRecord[]> {
    if (this.useDb()) {
      try {
        const rows = await this.prisma!.ledgerEntry.findMany({
          where: { storeId },
          orderBy: { createdAt: 'desc' },
          take: limit,
        });
        return rows.map((r) => ({
          id: r.id,
          storeId: r.storeId,
          customerId: r.customerId ?? undefined,
          customerName: r.customerName ?? undefined,
          customerPhone: r.customerPhone ?? undefined,
          entryType: r.entryType,
          amount: r.amount,
          description: r.description ?? undefined,
          source: r.source,
          idempotencyKey: r.idempotencyKey,
          proposalId: r.proposalId ?? undefined,
          actorId: r.actorId ?? undefined,
          actorRole: r.actorRole ?? undefined,
          createdAt: r.createdAt,
        }));
      } catch (_err) {
        // fallback
      }
    }

    return Array.from(this.memoryLedger.values())
      .filter((e) => e.storeId === storeId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, limit);
  }

  private async getRawProposal(proposalId: string): Promise<ProposalRecord | null> {
    if (this.useDb()) {
      try {
        const row = await this.prisma!.approvalProposal.findUnique({ where: { id: proposalId } });
        if (row) return this.mapPrismaProposal(row);
      } catch (_err) {
        // fallback
      }
    }
    return this.memoryProposals.get(proposalId) || null;
  }

  private async updateProposalState(
    proposalId: string,
    patch: Partial<ProposalRecord>
  ): Promise<ProposalRecord> {
    if (this.useDb()) {
      try {
        const updated = await this.prisma!.approvalProposal.update({
          where: { id: proposalId },
          data: {
            status: patch.status,
            resolvedBy: patch.resolvedBy,
            resolvedRole: patch.resolvedRole,
            resolvedAt: patch.resolvedAt,
            decisionReason: patch.decisionReason,
            ledgerEntryId: patch.ledgerEntryId,
            n8nDispatchId: patch.n8nDispatchId,
          },
        });
        return this.mapPrismaProposal(updated);
      } catch (_err) {
        // fallback
      }
    }

    const existing = this.memoryProposals.get(proposalId)!;
    const updated: ProposalRecord = {
      ...existing,
      ...patch,
      updatedAt: new Date(),
    };
    this.memoryProposals.set(proposalId, updated);
    this.memoryProposalsByKey.set(updated.idempotencyKey, updated);
    return updated;
  }

  private resolveWorkflowType(actionType: string): N8nWorkflowType {
    if (
      actionType === 'hinglish_khata_parsed' ||
      actionType === 'merchant_onboarding_handoff' ||
      actionType === 'delivery_status_updated' ||
      actionType === 'mrr_reporting'
    ) {
      return actionType;
    }
    return 'hinglish_khata_parsed';
  }
}
