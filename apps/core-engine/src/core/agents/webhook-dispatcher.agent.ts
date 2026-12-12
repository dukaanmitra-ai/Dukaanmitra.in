/**
 * WebhookDispatcherAgent — In-process n8n webhook dispatcher for core-engine events.
 *
 * Responsibilities:
 *  - Consumes STORE_ONBOARDED and DELIVERY_STATUS_UPDATED from `n8n_dispatcher` queue.
 *  - Fans out role-scoped payloads enforcing 5-tier RBAC field boundaries.
 *  - Guarantees idempotent delivery via persisted `WebhookDeliveryLog` keyed by
 *    `${eventId}:${targetRole}:${workflowTarget}`.
 *  - Signs every outbound HTTP request with HMAC-SHA256 (`X-DukaanMitra-Signature`).
 *  - Executes bounded exponential backoff retries without blocking core API responses.
 *  - Holds high-risk `finance` handoffs (onboarding financial activation & COD settlement)
 *    in `FinancialApproval` (`PENDING_APPROVAL`) until a `super_admin` approves release.
 */

import crypto from 'crypto';
import axios from 'axios';
import { Job } from 'bull';
import { PrismaClient } from '@prisma/client';
import { BaseEvent, EventType } from '../events/types';
import { UserRole, filterPayloadByRole } from '../auth/rbac';

export interface WebhookHttpResponse {
  status: number;
  data?: any;
}

export type WebhookHttpSender = (
  url: string,
  rawBody: string,
  headers: Record<string, string>,
  timeoutMs: number
) => Promise<WebhookHttpResponse>;

export interface WebhookDispatcherOptions {
  baseUrl?: string;
  signingSecret?: string;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  timeoutMs?: number;
  roleWebhookUrls?: Partial<Record<UserRole, string>>;
  httpSender?: WebhookHttpSender;
}

export interface DeliveryLogRecord {
  id: string;
  idempotencyKey: string;
  eventId: string;
  eventType: string;
  targetRole: UserRole;
  workflowTarget: string;
  webhookUrl: string;
  status: 'PENDING' | 'DELIVERED' | 'FAILED' | 'AWAITING_APPROVAL';
  attempts: number;
  responseStatus?: number | null;
  lastError?: string | null;
  payloadHash: string;
  deliveredAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface FinancialApprovalRecord {
  id: string;
  idempotencyKey: string;
  eventId: string;
  eventType: string;
  targetRole: UserRole;
  workflowTarget: string;
  webhookUrl: string;
  riskReason: string;
  payload: Record<string, any>;
  status: 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED';
  approvedBy?: string | null;
  approvedAt?: Date | null;
  rejectedBy?: string | null;
  rejectedAt?: Date | null;
  rejectionNote?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

interface DispatchTarget {
  targetRole: UserRole;
  workflowTarget: string;
  highRiskFinancial: boolean;
  riskReason?: string;
}

/**
 * Computes HMAC-SHA256 signature over `${timestamp}.${rawBody}`.
 */
export function signWebhookPayload(
  rawBody: string,
  timestamp: string,
  secret: string
): string {
  const digest = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${rawBody}`)
    .digest('hex');
  return `sha256=${digest}`;
}

/**
 * Constant-time verification of an incoming `X-DukaanMitra-Signature` header.
 */
export function verifyWebhookSignature(
  rawBody: string,
  timestamp: string,
  signatureHeader: string,
  secret: string
): boolean {
  const expected = signWebhookPayload(rawBody, timestamp, secret);
  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(signatureHeader, 'utf8');
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

const defaultHttpSender: WebhookHttpSender = async (url, rawBody, headers, timeoutMs) => {
  const res = await axios.post(url, rawBody, {
    headers,
    timeout: timeoutMs,
    validateStatus: () => true,
  });
  return { status: res.status, data: res.data };
};

export class WebhookDispatcherAgent {
  private readonly baseUrl: string;
  private readonly signingSecret: string;
  private readonly maxRetries: number;
  private readonly retryBaseDelayMs: number;
  private readonly timeoutMs: number;
  private readonly roleWebhookUrls: Partial<Record<UserRole, string>>;
  private readonly httpSender: WebhookHttpSender;

  // In-memory fallback stores for offline/unit-test environments
  private readonly memoryLogs: Map<string, DeliveryLogRecord> = new Map();
  private readonly memoryApprovals: Map<string, FinancialApprovalRecord> = new Map();

  constructor(
    private readonly prisma: PrismaClient,
    options: WebhookDispatcherOptions = {}
  ) {
    this.baseUrl = (options.baseUrl || process.env.N8N_WEBHOOK_BASE_URL || 'http://localhost:5678/webhook').replace(/\/$/, '');
    this.signingSecret = options.signingSecret || process.env.N8N_SIGNING_SECRET || 'dukaanmitra-n8n-dev-secret';
    this.maxRetries = options.maxRetries ?? 3;
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? 200;
    this.timeoutMs = options.timeoutMs ?? 5000;
    this.roleWebhookUrls = {
      super_admin: process.env.N8N_WEBHOOK_SUPER_ADMIN_URL,
      sales_rep: process.env.N8N_WEBHOOK_SALES_URL,
      delivery_lead: process.env.N8N_WEBHOOK_DELIVERY_URL,
      finance: process.env.N8N_WEBHOOK_FINANCE_URL,
      client: process.env.N8N_WEBHOOK_CLIENT_URL,
      ...options.roleWebhookUrls,
    };
    this.httpSender = options.httpSender ?? defaultHttpSender;
  }

  private canUsePrismaLog(): boolean {
    return Boolean(
      this.prisma &&
      (this.prisma as any).webhookDeliveryLog &&
      process.env.DB_MODE !== 'memory'
    );
  }

  private canUsePrismaApproval(): boolean {
    return Boolean(
      this.prisma &&
      (this.prisma as any).financialApproval &&
      process.env.DB_MODE !== 'memory'
    );
  }

  private resolveWebhookUrl(targetRole: UserRole, workflowTarget: string): string {
    const roleOverride = this.roleWebhookUrls[targetRole];
    if (roleOverride) {
      return roleOverride;
    }
    return `${this.baseUrl}/${workflowTarget}`;
  }

  private resolveTargets(event: BaseEvent): DispatchTarget[] {
    if (event.type === EventType.STORE_ONBOARDED) {
      return [
        {
          targetRole: 'sales_rep',
          workflowTarget: 'merchant-onboarding-sales',
          highRiskFinancial: false,
        },
        {
          targetRole: 'delivery_lead',
          workflowTarget: 'merchant-onboarding-delivery',
          highRiskFinancial: false,
        },
        {
          targetRole: 'finance',
          workflowTarget: 'merchant-onboarding-finance',
          highRiskFinancial: true,
          riskReason: 'New merchant financial activation and payout ledger onboarding requires super_admin approval',
        },
      ];
    }

    if (event.type === EventType.DELIVERY_STATUS_UPDATED) {
      const payload = event.payload || {};
      const targets: DispatchTarget[] = [
        {
          targetRole: 'delivery_lead',
          workflowTarget: 'delivery-status-ops',
          highRiskFinancial: false,
        },
        {
          targetRole: 'client',
          workflowTarget: 'delivery-status-consumer',
          highRiskFinancial: false,
        },
      ];

      const isCodSettlement =
        payload.codSettlement === true ||
        (payload.paymentType === 'ON-FULFILLMENT' &&
          (payload.fulfillmentCode === 'Order-delivered' || payload.orderState === 'Completed'));

      if (isCodSettlement) {
        targets.push({
          targetRole: 'finance',
          workflowTarget: 'cod-settlement-finance',
          highRiskFinancial: true,
          riskReason: `COD settlement posting for order ${payload.orderId || 'unknown'} requires super_admin approval`,
        });
      }

      return targets;
    }

    return [];
  }

  async process(job: Job<BaseEvent>): Promise<void> {
    const event = job.data;
    if (
      event.type !== EventType.STORE_ONBOARDED &&
      event.type !== EventType.DELIVERY_STATUS_UPDATED
    ) {
      return;
    }

    const eventId = event.id || `evt_${Date.now()}`;
    const targets = this.resolveTargets(event);

    for (const target of targets) {
      const idempotencyKey = `${eventId}:${target.targetRole}:${target.workflowTarget}`;

      // Idempotency check: skip if already delivered or awaiting approval
      const existingLog = await this.getDeliveryLog(idempotencyKey);
      if (
        existingLog &&
        (existingLog.status === 'DELIVERED' || existingLog.status === 'AWAITING_APPROVAL')
      ) {
        console.log(
          `[WebhookDispatcherAgent] Skipping duplicate dispatch for idempotencyKey=${idempotencyKey} (status=${existingLog.status})`
        );
        continue;
      }

      const webhookUrl = this.resolveWebhookUrl(target.targetRole, target.workflowTarget);
      const rawPayload = {
        eventId,
        eventType: event.type,
        ...event.payload,
        updatedAt: event.payload?.updatedAt || new Date().toISOString(),
      };
      const scopedPayload = filterPayloadByRole(target.targetRole, rawPayload);
      const payloadHash = crypto
        .createHash('sha256')
        .update(JSON.stringify(scopedPayload))
        .digest('hex');

      if (target.highRiskFinancial) {
        await this.holdForSuperAdminApproval({
          idempotencyKey,
          eventId,
          eventType: event.type,
          targetRole: target.targetRole,
          workflowTarget: target.workflowTarget,
          webhookUrl,
          riskReason: target.riskReason || 'High-risk financial action requires super_admin approval',
          payload: scopedPayload,
          payloadHash,
        });
        continue;
      }

      await this.dispatchWithRetries({
        idempotencyKey,
        eventId,
        eventType: event.type,
        targetRole: target.targetRole,
        workflowTarget: target.workflowTarget,
        webhookUrl,
        payload: scopedPayload,
        payloadHash,
      });
    }
  }

  private async holdForSuperAdminApproval(params: {
    idempotencyKey: string;
    eventId: string;
    eventType: string;
    targetRole: UserRole;
    workflowTarget: string;
    webhookUrl: string;
    riskReason: string;
    payload: Record<string, any>;
    payloadHash: string;
  }): Promise<FinancialApprovalRecord> {
    const existingApproval = await this.getApprovalByKey(params.idempotencyKey);
    if (existingApproval) {
      return existingApproval;
    }

    const approval = await this.createApprovalRecord(params);
    await this.upsertDeliveryLog({
      idempotencyKey: params.idempotencyKey,
      eventId: params.eventId,
      eventType: params.eventType,
      targetRole: params.targetRole,
      workflowTarget: params.workflowTarget,
      webhookUrl: params.webhookUrl,
      status: 'AWAITING_APPROVAL',
      attempts: 0,
      payloadHash: params.payloadHash,
    });

    console.log(
      `[WebhookDispatcherAgent] Held high-risk financial dispatch approvalId=${approval.id} (${params.workflowTarget}) for super_admin review`
    );

    // Notify super_admin webhook if configured (best-effort, non-blocking)
    const superAdminUrl = this.roleWebhookUrls.super_admin;
    if (superAdminUrl) {
      const notifyPayload = filterPayloadByRole('super_admin', {
        eventId: params.eventId,
        eventType: 'FINANCIAL_APPROVAL_REQUIRED',
        approvalId: approval.id,
        workflowTarget: params.workflowTarget,
        riskReason: params.riskReason,
        pendingPayload: params.payload,
        updatedAt: new Date().toISOString(),
      });
      const rawBody = JSON.stringify(notifyPayload);
      const timestamp = new Date().toISOString();
      const signature = signWebhookPayload(rawBody, timestamp, this.signingSecret);
      try {
        await this.httpSender(
          superAdminUrl,
          rawBody,
          {
            'Content-Type': 'application/json',
            'X-DukaanMitra-Signature': signature,
            'X-DukaanMitra-Timestamp': timestamp,
            'X-DukaanMitra-Event-Id': params.eventId,
            'X-DukaanMitra-Idempotency-Key': `${params.idempotencyKey}:notify_super_admin`,
            'X-DukaanMitra-Target-Role': 'super_admin',
          },
          this.timeoutMs
        );
      } catch (err) {
        console.warn('[WebhookDispatcherAgent] Failed to notify super_admin webhook:', err);
      }
    }

    return approval;
  }

  /**
   * Releases a held high-risk financial dispatch after `super_admin` approval.
   */
  async approveAndRelease(
    approvalId: string,
    approvedBy: string
  ): Promise<{ approval: FinancialApprovalRecord; delivery: DeliveryLogRecord }> {
    const approval = await this.getApprovalById(approvalId);
    if (!approval) {
      const err: any = new Error(`Financial approval not found: ${approvalId}`);
      err.statusCode = 404;
      throw err;
    }

    if (approval.status === 'APPROVED') {
      const existingLog = await this.getDeliveryLog(approval.idempotencyKey);
      return {
        approval,
        delivery: existingLog!,
      };
    }

    if (approval.status === 'REJECTED') {
      const err: any = new Error(`Financial approval ${approvalId} was already rejected`);
      err.statusCode = 409;
      throw err;
    }

    const updatedApproval = await this.updateApprovalStatus(approvalId, 'APPROVED', approvedBy);
    const payloadHash = crypto
      .createHash('sha256')
      .update(JSON.stringify(approval.payload))
      .digest('hex');

    const delivery = await this.dispatchWithRetries({
      idempotencyKey: approval.idempotencyKey,
      eventId: approval.eventId,
      eventType: approval.eventType,
      targetRole: approval.targetRole,
      workflowTarget: approval.workflowTarget,
      webhookUrl: approval.webhookUrl,
      payload: approval.payload,
      payloadHash,
    });

    return { approval: updatedApproval, delivery };
  }

  async rejectApproval(
    approvalId: string,
    rejectedBy: string,
    note?: string
  ): Promise<FinancialApprovalRecord> {
    const approval = await this.getApprovalById(approvalId);
    if (!approval) {
      const err: any = new Error(`Financial approval not found: ${approvalId}`);
      err.statusCode = 404;
      throw err;
    }
    if (approval.status !== 'PENDING_APPROVAL') {
      const err: any = new Error(`Financial approval ${approvalId} is already ${approval.status}`);
      err.statusCode = 409;
      throw err;
    }

    const updated = await this.updateApprovalStatus(approvalId, 'REJECTED', rejectedBy, note);
    await this.upsertDeliveryLog({
      idempotencyKey: approval.idempotencyKey,
      eventId: approval.eventId,
      eventType: approval.eventType,
      targetRole: approval.targetRole,
      workflowTarget: approval.workflowTarget,
      webhookUrl: approval.webhookUrl,
      status: 'FAILED',
      attempts: 0,
      lastError: note ? `Rejected by super_admin: ${note}` : 'Rejected by super_admin',
      payloadHash: crypto.createHash('sha256').update(JSON.stringify(approval.payload)).digest('hex'),
    });
    return updated;
  }

  async listPendingApprovals(): Promise<FinancialApprovalRecord[]> {
    if (this.canUsePrismaApproval()) {
      try {
        const rows = await this.prisma.financialApproval.findMany({
          where: { status: 'PENDING_APPROVAL' },
          orderBy: { createdAt: 'desc' },
        });
        return rows.map(r => this.mapApprovalRow(r));
      } catch (_err) {
        // Fall back to memory
      }
    }

    return Array.from(this.memoryApprovals.values()).filter(a => a.status === 'PENDING_APPROVAL');
  }

  async getDeliveryLog(idempotencyKey: string): Promise<DeliveryLogRecord | null> {
    if (this.canUsePrismaLog()) {
      try {
        const row = await this.prisma.webhookDeliveryLog.findUnique({
          where: { idempotencyKey },
        });
        return row ? this.mapLogRow(row) : null;
      } catch (_err) {
        // Fall back to memory
      }
    }
    return this.memoryLogs.get(idempotencyKey) ?? null;
  }

  async listDeliveryLogs(): Promise<DeliveryLogRecord[]> {
    if (this.canUsePrismaLog()) {
      try {
        const rows = await this.prisma.webhookDeliveryLog.findMany({
          orderBy: { createdAt: 'desc' },
        });
        return rows.map(r => this.mapLogRow(r));
      } catch (_err) {
        // Fall back to memory
      }
    }
    return Array.from(this.memoryLogs.values());
  }

  private async dispatchWithRetries(params: {
    idempotencyKey: string;
    eventId: string;
    eventType: string;
    targetRole: UserRole;
    workflowTarget: string;
    webhookUrl: string;
    payload: Record<string, any>;
    payloadHash: string;
  }): Promise<DeliveryLogRecord> {
    const rawBody = JSON.stringify(params.payload);
    let lastError: string | null = null;
    let lastStatus: number | null = null;

    for (let attempt = 1; attempt <= this.maxRetries; attempt++) {
      const timestamp = new Date().toISOString();
      const signature = signWebhookPayload(rawBody, timestamp, this.signingSecret);
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-DukaanMitra-Signature': signature,
        'X-DukaanMitra-Timestamp': timestamp,
        'X-DukaanMitra-Event-Id': params.eventId,
        'X-DukaanMitra-Idempotency-Key': params.idempotencyKey,
        'X-DukaanMitra-Target-Role': params.targetRole,
      };

      try {
        const res = await this.httpSender(params.webhookUrl, rawBody, headers, this.timeoutMs);
        lastStatus = res.status;

        if (res.status >= 200 && res.status < 300) {
          return await this.upsertDeliveryLog({
            idempotencyKey: params.idempotencyKey,
            eventId: params.eventId,
            eventType: params.eventType,
            targetRole: params.targetRole,
            workflowTarget: params.workflowTarget,
            webhookUrl: params.webhookUrl,
            status: 'DELIVERED',
            attempts: attempt,
            responseStatus: res.status,
            lastError: null,
            payloadHash: params.payloadHash,
            deliveredAt: new Date(),
          });
        }

        lastError = `HTTP ${res.status}`;
      } catch (err: any) {
        lastError = err?.message || String(err);
      }

      if (attempt < this.maxRetries) {
        const backoffMs = this.retryBaseDelayMs * Math.pow(2, attempt - 1);
        await new Promise(resolve => setTimeout(resolve, backoffMs));
      }
    }

    console.warn(
      `[WebhookDispatcherAgent] Delivery failed after ${this.maxRetries} attempts for ${params.idempotencyKey}: ${lastError}`
    );

    return await this.upsertDeliveryLog({
      idempotencyKey: params.idempotencyKey,
      eventId: params.eventId,
      eventType: params.eventType,
      targetRole: params.targetRole,
      workflowTarget: params.workflowTarget,
      webhookUrl: params.webhookUrl,
      status: 'FAILED',
      attempts: this.maxRetries,
      responseStatus: lastStatus,
      lastError,
      payloadHash: params.payloadHash,
    });
  }

  private async upsertDeliveryLog(data: {
    idempotencyKey: string;
    eventId: string;
    eventType: string;
    targetRole: UserRole;
    workflowTarget: string;
    webhookUrl: string;
    status: DeliveryLogRecord['status'];
    attempts: number;
    responseStatus?: number | null;
    lastError?: string | null;
    payloadHash: string;
    deliveredAt?: Date | null;
  }): Promise<DeliveryLogRecord> {
    if (this.canUsePrismaLog()) {
      try {
        const row = await this.prisma.webhookDeliveryLog.upsert({
          where: { idempotencyKey: data.idempotencyKey },
          create: {
            idempotencyKey: data.idempotencyKey,
            eventId: data.eventId,
            eventType: data.eventType,
            targetRole: data.targetRole,
            workflowTarget: data.workflowTarget,
            webhookUrl: data.webhookUrl,
            status: data.status,
            attempts: data.attempts,
            responseStatus: data.responseStatus ?? null,
            lastError: data.lastError ?? null,
            payloadHash: data.payloadHash,
            deliveredAt: data.deliveredAt ?? null,
          },
          update: {
            status: data.status,
            attempts: data.attempts,
            responseStatus: data.responseStatus ?? null,
            lastError: data.lastError ?? null,
            deliveredAt: data.deliveredAt ?? null,
          },
        });
        return this.mapLogRow(row);
      } catch (_err) {
        // Fall back to memory
      }
    }

    const existing = this.memoryLogs.get(data.idempotencyKey);
    const now = new Date();
    const record: DeliveryLogRecord = {
      id: existing?.id || `whlog_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      ...data,
      responseStatus: data.responseStatus ?? null,
      lastError: data.lastError ?? null,
      deliveredAt: data.deliveredAt ?? null,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    };
    this.memoryLogs.set(data.idempotencyKey, record);
    return record;
  }

  private async createApprovalRecord(params: {
    idempotencyKey: string;
    eventId: string;
    eventType: string;
    targetRole: UserRole;
    workflowTarget: string;
    webhookUrl: string;
    riskReason: string;
    payload: Record<string, any>;
  }): Promise<FinancialApprovalRecord> {
    if (this.canUsePrismaApproval()) {
      try {
        const row = await this.prisma.financialApproval.create({
          data: {
            idempotencyKey: params.idempotencyKey,
            eventId: params.eventId,
            eventType: params.eventType,
            targetRole: params.targetRole,
            workflowTarget: params.workflowTarget,
            webhookUrl: params.webhookUrl,
            riskReason: params.riskReason,
            payload: params.payload as any,
            status: 'PENDING_APPROVAL',
          },
        });
        return this.mapApprovalRow(row);
      } catch (_err) {
        // Fall back to memory
      }
    }

    const now = new Date();
    const record: FinancialApprovalRecord = {
      id: `finapp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      idempotencyKey: params.idempotencyKey,
      eventId: params.eventId,
      eventType: params.eventType,
      targetRole: params.targetRole,
      workflowTarget: params.workflowTarget,
      webhookUrl: params.webhookUrl,
      riskReason: params.riskReason,
      payload: params.payload,
      status: 'PENDING_APPROVAL',
      approvedBy: null,
      approvedAt: null,
      rejectedBy: null,
      rejectedAt: null,
      rejectionNote: null,
      createdAt: now,
      updatedAt: now,
    };
    this.memoryApprovals.set(record.id, record);
    return record;
  }

  private async getApprovalByKey(idempotencyKey: string): Promise<FinancialApprovalRecord | null> {
    if (this.canUsePrismaApproval()) {
      try {
        const row = await this.prisma.financialApproval.findUnique({
          where: { idempotencyKey },
        });
        return row ? this.mapApprovalRow(row) : null;
      } catch (_err) {
        // Fall back to memory
      }
    }
    for (const rec of this.memoryApprovals.values()) {
      if (rec.idempotencyKey === idempotencyKey) return rec;
    }
    return null;
  }

  private async getApprovalById(id: string): Promise<FinancialApprovalRecord | null> {
    if (this.canUsePrismaApproval()) {
      try {
        const row = await this.prisma.financialApproval.findUnique({ where: { id } });
        return row ? this.mapApprovalRow(row) : null;
      } catch (_err) {
        // Fall back to memory
      }
    }
    return this.memoryApprovals.get(id) ?? null;
  }

  private async updateApprovalStatus(
    id: string,
    status: 'APPROVED' | 'REJECTED',
    actorId: string,
    note?: string
  ): Promise<FinancialApprovalRecord> {
    const now = new Date();
    if (this.canUsePrismaApproval()) {
      try {
        const row = await this.prisma.financialApproval.update({
          where: { id },
          data:
            status === 'APPROVED'
              ? { status, approvedBy: actorId, approvedAt: now }
              : { status, rejectedBy: actorId, rejectedAt: now, rejectionNote: note ?? null },
        });
        return this.mapApprovalRow(row);
      } catch (_err) {
        // Fall back to memory
      }
    }

    const existing = this.memoryApprovals.get(id)!;
    const updated: FinancialApprovalRecord = {
      ...existing,
      status,
      approvedBy: status === 'APPROVED' ? actorId : existing.approvedBy,
      approvedAt: status === 'APPROVED' ? now : existing.approvedAt,
      rejectedBy: status === 'REJECTED' ? actorId : existing.rejectedBy,
      rejectedAt: status === 'REJECTED' ? now : existing.rejectedAt,
      rejectionNote: status === 'REJECTED' ? (note ?? null) : existing.rejectionNote,
      updatedAt: now,
    };
    this.memoryApprovals.set(id, updated);
    return updated;
  }

  private mapLogRow(row: any): DeliveryLogRecord {
    return {
      id: row.id,
      idempotencyKey: row.idempotencyKey,
      eventId: row.eventId,
      eventType: row.eventType,
      targetRole: row.targetRole as UserRole,
      workflowTarget: row.workflowTarget,
      webhookUrl: row.webhookUrl,
      status: row.status as DeliveryLogRecord['status'],
      attempts: row.attempts,
      responseStatus: row.responseStatus,
      lastError: row.lastError,
      payloadHash: row.payloadHash,
      deliveredAt: row.deliveredAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private mapApprovalRow(row: any): FinancialApprovalRecord {
    return {
      id: row.id,
      idempotencyKey: row.idempotencyKey,
      eventId: row.eventId,
      eventType: row.eventType,
      targetRole: row.targetRole as UserRole,
      workflowTarget: row.workflowTarget,
      webhookUrl: row.webhookUrl,
      riskReason: row.riskReason,
      payload: row.payload as Record<string, any>,
      status: row.status as FinancialApprovalRecord['status'],
      approvedBy: row.approvedBy,
      approvedAt: row.approvedAt,
      rejectedBy: row.rejectedBy,
      rejectedAt: row.rejectedAt,
      rejectionNote: row.rejectionNote,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
