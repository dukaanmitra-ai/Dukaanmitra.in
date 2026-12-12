import axios from 'axios';
import crypto from 'crypto';
import { PrismaClient } from '@prisma/client';
import { EventSource, EventStatus, EventType } from '../events/types';
import { isValidActorRole, signHmacSha256 } from './rbac';
import { resolveWorkflowRoute, WorkflowConfigOptions } from './workflow-config';

export interface OutboxRow {
  id: string;
  eventId: string;
  workflowKey: string;
  targetUrl: string;
  idempotencyKey: string;
  payload: any;
  headers?: any;
  status: string;
  attempts: number;
  maxAttempts: number;
  nextAttemptAt: Date;
  lockedAt?: Date | null;
  lockedBy?: string | null;
  dispatchedAt?: Date | null;
  lastError?: string | null;
  lastStatusCode?: number | null;
}

export interface ScheduleRow {
  id: string;
  scheduleKey: string;
  eventType: string;
  workflowKey: string;
  intervalMinutes: number;
  payload?: any;
  enabled: boolean;
  lastRunAt?: Date | null;
  nextRunAt: Date;
}

export interface HttpPostResult {
  status: number;
  data?: any;
}

export type HttpPostFn = (
  url: string,
  rawBody: string,
  headers: Record<string, string>,
  timeoutMs: number
) => Promise<HttpPostResult>;

export interface OutboxWorkerOptions {
  workerId?: string;
  pollIntervalMs?: number;
  batchSize?: number;
  scheduleBatchSize?: number;
  baseBackoffMs?: number;
  httpTimeoutMs?: number;
  webhookSecret?: string;
  workflowConfig?: WorkflowConfigOptions;
  httpPost?: HttpPostFn;
}

const defaultHttpPost: HttpPostFn = async (url, rawBody, headers, timeoutMs) => {
  const response = await axios.post(url, rawBody, {
    headers,
    timeout: timeoutMs,
    validateStatus: () => true,
  });
  return { status: response.status, data: response.data };
};

export class OutboxWorker {
  private workerId: string;
  private pollIntervalMs: number;
  private batchSize: number;
  private scheduleBatchSize: number;
  private baseBackoffMs: number;
  private httpTimeoutMs: number;
  private webhookSecret: string;
  private workflowConfig: WorkflowConfigOptions;
  private httpPost: HttpPostFn;
  private timer: NodeJS.Timeout | null = null;
  private isRunning = false;

  constructor(private prisma: PrismaClient, options: OutboxWorkerOptions = {}) {
    this.workerId = options.workerId || `worker-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
    this.pollIntervalMs = options.pollIntervalMs ?? Number(process.env.OUTBOX_POLL_INTERVAL_MS || 2000);
    this.batchSize = options.batchSize ?? Number(process.env.OUTBOX_BATCH_SIZE || 10);
    this.scheduleBatchSize = options.scheduleBatchSize ?? 10;
    this.baseBackoffMs = options.baseBackoffMs ?? Number(process.env.OUTBOX_BASE_BACKOFF_MS || 2000);
    this.httpTimeoutMs = options.httpTimeoutMs ?? Number(process.env.OUTBOX_HTTP_TIMEOUT_MS || 10000);
    this.webhookSecret =
      options.webhookSecret ||
      process.env.N8N_WEBHOOK_SECRET ||
      process.env.INTEGRATION_HMAC_SECRET ||
      'dukaanmitra-dev-webhook-secret';
    this.workflowConfig = options.workflowConfig || {};
    this.httpPost = options.httpPost || defaultHttpPost;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.tick().catch((err) => {
        console.error('[OutboxWorker] Poll tick failed:', err);
      });
    }, this.pollIntervalMs);
    if (typeof this.timer.unref === 'function') {
      this.timer.unref();
    }
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async tick(): Promise<{ scheduled: number; dispatched: number }> {
    if (this.isRunning) {
      return { scheduled: 0, dispatched: 0 };
    }
    this.isRunning = true;
    try {
      const scheduled = await this.pollSchedules();
      const dispatched = await this.processOnce();
      return { scheduled, dispatched };
    } finally {
      this.isRunning = false;
    }
  }

  /**
   * Claims due PENDING WorkflowOutbox rows atomically using PostgreSQL
   * `FOR UPDATE SKIP LOCKED` so concurrent workers never double-claim a job.
   */
  async claimPendingBatch(): Promise<OutboxRow[]> {
    const claimed = await (this.prisma as any).$queryRaw<OutboxRow[]>`
      WITH claimed AS (
        SELECT id
        FROM "WorkflowOutbox"
        WHERE status = 'PENDING'
          AND "nextAttemptAt" <= NOW()
        ORDER BY "nextAttemptAt" ASC, "createdAt" ASC
        LIMIT ${this.batchSize}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE "WorkflowOutbox" o
      SET status = 'PROCESSING',
          "lockedAt" = NOW(),
          "lockedBy" = ${this.workerId},
          attempts = o.attempts + 1,
          "updatedAt" = NOW()
      FROM claimed
      WHERE o.id = claimed.id
      RETURNING o.*
    `;
    return Array.isArray(claimed) ? claimed : [];
  }

  /**
   * Claims and dispatches one batch of pending WorkflowOutbox rows.
   */
  async processOnce(): Promise<number> {
    const rows = await this.claimPendingBatch();
    for (const row of rows) {
      await this.dispatchRow(row);
    }
    return rows.length;
  }

  /**
   * Dispatches a single claimed outbox row to its configured n8n webhook URL
   * with HMAC-SHA256 signature and Idempotency-Key headers.
   */
  async dispatchRow(row: OutboxRow): Promise<void> {
    const timestamp = new Date().toISOString();
    const meta = row.payload?.metadata || {};
    const actorRole = isValidActorRole(meta.actorRole) ? meta.actorRole : 'finance';
    const actorId =
      typeof meta.actorId === 'string' && meta.actorId.trim()
        ? meta.actorId.trim()
        : `outbox-worker:${this.workerId}`;
    const actor = { id: actorId, role: actorRole };

    const rawBody = JSON.stringify({
      outboxId: row.id,
      eventId: row.eventId,
      workflowKey: row.workflowKey,
      idempotencyKey: row.idempotencyKey,
      actor,
      timestamp,
      data: row.payload,
    });

    const signature = signHmacSha256(rawBody, this.webhookSecret);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Idempotency-Key': row.idempotencyKey,
      'X-DukaanMitra-Signature': signature,
      'X-DukaanMitra-Timestamp': timestamp,
      'X-DukaanMitra-Workflow': row.workflowKey,
      'X-Actor-Id': actor.id,
      'X-Actor-Role': actor.role,
      ...(row.headers && typeof row.headers === 'object' ? row.headers : {}),
    };

    try {
      const response = await this.httpPost(row.targetUrl, rawBody, headers, this.httpTimeoutMs);

      if (response.status >= 200 && response.status < 300) {
        await (this.prisma.workflowOutbox as any).update({
          where: { id: row.id },
          data: {
            status: 'DISPATCHED',
            dispatchedAt: new Date(),
            lastStatusCode: response.status,
            lastError: null,
            lockedAt: null,
            lockedBy: null,
          },
        });
        await (this.prisma.event as any).update({
          where: { id: row.eventId },
          data: { status: EventStatus.COMPLETED },
        }).catch(() => {});
        return;
      }

      await this.handleFailure(
        row,
        `n8n webhook returned HTTP ${response.status}`,
        response.status
      );
    } catch (err: any) {
      await this.handleFailure(
        row,
        err instanceof Error ? err.message : 'Unknown HTTP dispatch error',
        undefined
      );
    }
  }

  calculateBackoffMs(attemptNumber: number): number {
    const exponent = Math.max(0, attemptNumber - 1);
    return this.baseBackoffMs * Math.pow(2, exponent);
  }

  private async handleFailure(
    row: OutboxRow,
    errorMessage: string,
    statusCode?: number
  ): Promise<void> {
    const exhausted = row.attempts >= row.maxAttempts;

    if (exhausted) {
      await (this.prisma.workflowOutbox as any).update({
        where: { id: row.id },
        data: {
          status: 'DEAD_LETTERED',
          lastError: errorMessage,
          lastStatusCode: statusCode ?? null,
          lockedAt: null,
          lockedBy: null,
        },
      });
      await (this.prisma.event as any).update({
        where: { id: row.eventId },
        data: { status: EventStatus.FAILED },
      }).catch(() => {});
      return;
    }

    const delayMs = this.calculateBackoffMs(row.attempts);
    const nextAttemptAt = new Date(Date.now() + delayMs);

    await (this.prisma.workflowOutbox as any).update({
      where: { id: row.id },
      data: {
        status: 'PENDING',
        nextAttemptAt,
        lastError: errorMessage,
        lastStatusCode: statusCode ?? null,
        lockedAt: null,
        lockedBy: null,
      },
    });
  }

  /**
   * Polls due WorkflowSchedule rows inside a PostgreSQL transaction using
   * `FOR UPDATE SKIP LOCKED` and inserts one idempotent Event + WorkflowOutbox
   * row per schedule window.
   */
  async pollSchedules(now: Date = new Date()): Promise<number> {
    return await this.prisma.$transaction(async (tx: any) => {
      const dueSchedules = await tx.$queryRaw<ScheduleRow[]>`
        SELECT *
        FROM "WorkflowSchedule"
        WHERE enabled = true
          AND "nextRunAt" <= ${now}
        ORDER BY "nextRunAt" ASC
        LIMIT ${this.scheduleBatchSize}
        FOR UPDATE SKIP LOCKED
      `;

      const schedules = Array.isArray(dueSchedules) ? dueSchedules : [];
      let enqueuedCount = 0;

      for (const schedule of schedules) {
        const windowDate = new Date(schedule.nextRunAt);
        const periodEnd = new Date(
          windowDate.getTime() + schedule.intervalMinutes * 60_000
        );
        const windowIdempotencyKey = `schedule:${schedule.scheduleKey}:${windowDate.toISOString()}`;

        const existingEvent = await tx.event.findUnique({
          where: { idempotencyKey: windowIdempotencyKey },
        });

        if (!existingEvent) {
          const eventType = schedule.eventType as EventType;
          const route = resolveWorkflowRoute(eventType, this.workflowConfig);
          const payload = {
            ...(schedule.payload && typeof schedule.payload === 'object' ? schedule.payload : {}),
            scheduleKey: schedule.scheduleKey,
            periodStart: windowDate.toISOString(),
            periodEnd: periodEnd.toISOString(),
          };

          const createdEvent = await tx.event.create({
            data: {
              idempotencyKey: windowIdempotencyKey,
              type: eventType,
              source: EventSource.SYSTEM,
              payload,
              metadata: {
                scheduleId: schedule.id,
                scheduleKey: schedule.scheduleKey,
                scheduledWindow: windowDate.toISOString(),
              },
              status: EventStatus.PENDING,
            },
          });

          if (route) {
            await tx.workflowOutbox.create({
              data: {
                eventId: createdEvent.id,
                workflowKey: schedule.workflowKey || route.workflowKey,
                targetUrl: route.targetUrl,
                idempotencyKey: windowIdempotencyKey,
                payload: {
                  eventId: createdEvent.id,
                  eventType: createdEvent.type,
                  source: createdEvent.source,
                  workflowKey: schedule.workflowKey || route.workflowKey,
                  idempotencyKey: windowIdempotencyKey,
                  payload,
                  metadata: createdEvent.metadata,
                },
                status: 'PENDING',
                attempts: 0,
                maxAttempts: route.maxAttempts,
                nextAttemptAt: now,
              },
            });
          }

          enqueuedCount += 1;
        }

        // Advance nextRunAt past `now` to avoid runaway catch-up bursts
        let nextRunAt = periodEnd;
        while (nextRunAt.getTime() <= now.getTime()) {
          nextRunAt = new Date(nextRunAt.getTime() + schedule.intervalMinutes * 60_000);
        }

        await tx.workflowSchedule.update({
          where: { id: schedule.id },
          data: {
            lastRunAt: now,
            nextRunAt,
          },
        });
      }

      return enqueuedCount;
    });
  }
}
