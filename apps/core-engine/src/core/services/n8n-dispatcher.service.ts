import crypto from 'crypto';
import axios from 'axios';
import Queue from 'bull';
import { PrismaClient } from '@prisma/client';
import { BaseEvent, EventType } from '../events/types';

export type N8nWorkflowType =
  | 'hinglish_khata_parsed'
  | 'merchant_onboarding_handoff'
  | 'delivery_status_updated'
  | 'mrr_reporting';

export interface N8nDispatchRecord {
  id: string;
  eventId?: string;
  proposalId?: string;
  workflowType: N8nWorkflowType;
  idempotencyKey: string;
  targetUrl: string;
  signature: string;
  payload: Record<string, any>;
  status: 'PENDING' | 'DELIVERED' | 'FAILED';
  responseCode?: number;
  createdAt: Date;
}

export type WebhookSenderFn = (
  url: string,
  body: string,
  headers: Record<string, string>
) => Promise<{ status: number }>;

export class N8nDispatcherService {
  private prisma?: PrismaClient;
  private secret: string;
  private baseUrl: string;
  private sender: WebhookSenderFn;
  private memoryLogs: Map<string, N8nDispatchRecord> = new Map();

  constructor(
    prisma?: PrismaClient,
    options?: {
      secret?: string;
      baseUrl?: string;
      sender?: WebhookSenderFn;
    }
  ) {
    this.prisma = prisma;
    this.secret = options?.secret || process.env.N8N_WEBHOOK_SECRET || 'dukaanmitra-n8n-webhook-secret';
    this.baseUrl = (options?.baseUrl || process.env.N8N_WEBHOOK_BASE_URL || 'http://n8n:5678/webhook').replace(/\/$/, '');
    this.sender = options?.sender || this.defaultSender;
  }

  private useDb(): boolean {
    return Boolean(this.prisma && process.env.DB_MODE !== 'memory' && process.env.DATABASE_URL);
  }

  private defaultSender: WebhookSenderFn = async (url, body, headers) => {
    if (!process.env.N8N_WEBHOOK_BASE_URL && process.env.NODE_ENV !== 'production') {
      // Dry-run delivery in local/test mode when external n8n host is not configured
      return { status: 202 };
    }
    const resp = await axios.post(url, body, {
      headers,
      timeout: 8000,
      validateStatus: () => true,
    });
    return { status: resp.status };
  };

  public signPayload(rawBody: string): string {
    return 'sha256=' + crypto.createHmac('sha256', this.secret).update(rawBody, 'utf8').digest('hex');
  }

  public verifySignature(rawBody: string, signatureHeader: string): boolean {
    const expected = this.signPayload(rawBody);
    if (signatureHeader.length !== expected.length) return false;
    return crypto.timingSafeEqual(Buffer.from(signatureHeader), Buffer.from(expected));
  }

  public resolveWorkflowUrl(workflowType: N8nWorkflowType): string {
    const envOverride: Record<N8nWorkflowType, string | undefined> = {
      hinglish_khata_parsed: process.env.N8N_WEBHOOK_KHATA,
      merchant_onboarding_handoff: process.env.N8N_WEBHOOK_ONBOARDING,
      delivery_status_updated: process.env.N8N_WEBHOOK_DELIVERY,
      mrr_reporting: process.env.N8N_WEBHOOK_MRR,
    };
    return envOverride[workflowType] || `${this.baseUrl}/${workflowType}`;
  }

  private mapEventToWorkflow(event: BaseEvent): N8nWorkflowType | null {
    switch (event.type) {
      case EventType.HINGLISH_KHATA_PARSED:
        return 'hinglish_khata_parsed';
      case EventType.MERCHANT_ONBOARDING_HANDOFF:
        return 'merchant_onboarding_handoff';
      case EventType.DELIVERY_STATUS_UPDATED:
        return 'delivery_status_updated';
      case EventType.MRR_REPORT_REQUESTED:
        return 'mrr_reporting';
      case EventType.APPROVAL_APPROVED: {
        const actionType = event.payload?.actionType;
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
      default:
        return null;
    }
  }

  async findByIdempotencyKey(idempotencyKey: string): Promise<N8nDispatchRecord | null> {
    if (this.useDb()) {
      try {
        const row = await this.prisma!.n8nDispatchLog.findUnique({
          where: { idempotencyKey },
        });
        if (row) {
          return {
            id: row.id,
            eventId: row.eventId ?? undefined,
            proposalId: row.proposalId ?? undefined,
            workflowType: row.workflowType as N8nWorkflowType,
            idempotencyKey: row.idempotencyKey,
            targetUrl: row.targetUrl,
            signature: row.signature,
            payload: row.payload as Record<string, any>,
            status: row.status as 'PENDING' | 'DELIVERED' | 'FAILED',
            responseCode: row.responseCode ?? undefined,
            createdAt: row.createdAt,
          };
        }
      } catch (_err) {
        // fallback
      }
    }
    return this.memoryLogs.get(idempotencyKey) || null;
  }

  async dispatch(params: {
    workflowType: N8nWorkflowType;
    idempotencyKey: string;
    payload: Record<string, any>;
    eventId?: string;
    proposalId?: string;
  }): Promise<{ record: N8nDispatchRecord; deduplicated: boolean }> {
    const existing = await this.findByIdempotencyKey(params.idempotencyKey);
    if (existing) {
      return { record: existing, deduplicated: true };
    }

    const targetUrl = this.resolveWorkflowUrl(params.workflowType);
    const envelope = {
      workflowType: params.workflowType,
      idempotencyKey: params.idempotencyKey,
      eventId: params.eventId,
      proposalId: params.proposalId,
      timestamp: new Date().toISOString(),
      payload: params.payload,
    };
    const rawBody = JSON.stringify(envelope);
    const signature = this.signPayload(rawBody);

    let status: 'DELIVERED' | 'FAILED' = 'DELIVERED';
    let responseCode = 200;

    try {
      const resp = await this.sender(targetUrl, rawBody, {
        'Content-Type': 'application/json',
        'X-DukaanMitra-Signature': signature,
        'X-Idempotency-Key': params.idempotencyKey,
        'X-Workflow-Type': params.workflowType,
      });
      responseCode = resp.status;
      if (resp.status >= 400) {
        status = 'FAILED';
      }
    } catch (_err) {
      status = 'FAILED';
      responseCode = 502;
    }

    if (this.useDb()) {
      try {
        const saved = await this.prisma!.n8nDispatchLog.create({
          data: {
            eventId: params.eventId || null,
            proposalId: params.proposalId || null,
            workflowType: params.workflowType,
            idempotencyKey: params.idempotencyKey,
            targetUrl,
            signature,
            payload: envelope,
            status,
            responseCode,
          },
        });
        const record: N8nDispatchRecord = {
          id: saved.id,
          eventId: saved.eventId ?? undefined,
          proposalId: saved.proposalId ?? undefined,
          workflowType: saved.workflowType as N8nWorkflowType,
          idempotencyKey: saved.idempotencyKey,
          targetUrl: saved.targetUrl,
          signature: saved.signature,
          payload: saved.payload as Record<string, any>,
          status: saved.status as 'PENDING' | 'DELIVERED' | 'FAILED',
          responseCode: saved.responseCode ?? undefined,
          createdAt: saved.createdAt,
        };
        return { record, deduplicated: false };
      } catch (_err) {
        // fallback to memory
      }
    }

    const record: N8nDispatchRecord = {
      id: 'n8n_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
      eventId: params.eventId,
      proposalId: params.proposalId,
      workflowType: params.workflowType,
      idempotencyKey: params.idempotencyKey,
      targetUrl,
      signature,
      payload: envelope,
      status,
      responseCode,
      createdAt: new Date(),
    };
    this.memoryLogs.set(params.idempotencyKey, record);
    return { record, deduplicated: false };
  }

  async process(job: Queue.Job<BaseEvent>): Promise<void> {
    const event = job.data;
    const workflowType = this.mapEventToWorkflow(event);
    if (!workflowType) return;

    const idempotencyKey =
      (event.payload?.idempotencyKey as string | undefined) ||
      event.idempotencyKey ||
      `evt:${event.id || job.id}`;

    await this.dispatch({
      workflowType,
      idempotencyKey,
      eventId: event.id,
      proposalId: event.payload?.proposalId,
      payload: event.payload,
    });
  }

  async listDispatches(): Promise<N8nDispatchRecord[]> {
    if (this.useDb()) {
      try {
        const rows = await this.prisma!.n8nDispatchLog.findMany({
          orderBy: { createdAt: 'desc' },
          take: 100,
        });
        return rows.map((row) => ({
          id: row.id,
          eventId: row.eventId ?? undefined,
          proposalId: row.proposalId ?? undefined,
          workflowType: row.workflowType as N8nWorkflowType,
          idempotencyKey: row.idempotencyKey,
          targetUrl: row.targetUrl,
          signature: row.signature,
          payload: row.payload as Record<string, any>,
          status: row.status as 'PENDING' | 'DELIVERED' | 'FAILED',
          responseCode: row.responseCode ?? undefined,
          createdAt: row.createdAt,
        }));
      } catch (_err) {
        // fallback
      }
    }
    return Array.from(this.memoryLogs.values());
  }
}
