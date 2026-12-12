import crypto from "crypto";
import { PrismaClient } from "@prisma/client";
import { BaseEvent, EventSource, EventStatus, EventType } from "../events/types";
import { ActorContext, canRoleResolveApproval } from "./rbac";
import {
  evaluateApprovalRequirement,
  resolveWorkflowRoute,
  WorkflowConfigOptions,
} from "./workflow-config";

export class ForbiddenError extends Error {
  public readonly statusCode = 403;
  constructor(message: string) {
    super(message);
    this.name = "ForbiddenError";
  }
}

export class NotFoundError extends Error {
  public readonly statusCode = 404;
  constructor(message: string) {
    super(message);
    this.name = "NotFoundError";
  }
}

export class ConflictError extends Error {
  public readonly statusCode = 409;
  constructor(message: string) {
    super(message);
    this.name = "ConflictError";
  }
}

export interface IngestEventResult {
  event: BaseEvent;
  duplicate: boolean;
  outboxId?: string;
  outboxStatus?: string;
  approvalCheckpointId?: string;
  approvalStatus?: string;
}

export interface AuditEntryInput {
  actorId?: string;
  actorRole?: string;
  action: string;
  endpoint: string;
  outcome: "ALLOWED" | "DENIED" | "ERROR";
  statusCode: number;
  reason?: string;
  metadata?: Record<string, unknown>;
}

export class OutboxService {
  constructor(
    private prisma: PrismaClient,
    private workflowConfig: WorkflowConfigOptions = {}
  ) {}

  /**
   * Atomically persists an Event and (when mapped to an n8n workflow) its
   * WorkflowOutbox row — plus an ApprovalCheckpoint if risk/approval gates apply.
   * Deduplicates strictly by `idempotencyKey` so duplicate deliveries never
   * create a second Event or WorkflowOutbox row.
   */
  async ingestEvent(event: BaseEvent, actor?: ActorContext): Promise<IngestEventResult> {
    const idempotencyKey =
      event.idempotencyKey ||
      (event.metadata?.idempotencyKey as string | undefined) ||
      `evt:${event.type}:${crypto.randomUUID()}`;

    const route = resolveWorkflowRoute(event.type, this.workflowConfig);
    const approvalEval = evaluateApprovalRequirement(event, this.workflowConfig);

    try {
      return await this.prisma.$transaction(async (tx) => {
        const existingEvent = await tx.event.findUnique({
          where: { idempotencyKey },
          include: {
            outboxItems: true,
            approvalCheckpoints: true,
          },
        });

        if (existingEvent) {
          const existingOutbox = existingEvent.outboxItems?.[0];
          const existingCheckpoint = existingEvent.approvalCheckpoints?.[0];
          return {
            event: {
              id: existingEvent.id,
              idempotencyKey: existingEvent.idempotencyKey ?? undefined,
              type: existingEvent.type as EventType,
              source: existingEvent.source as EventSource,
              payload: existingEvent.payload as Record<string, unknown>,
              metadata: (existingEvent.metadata as Record<string, unknown>) ?? undefined,
              status: existingEvent.status as EventStatus,
              createdAt: existingEvent.createdAt,
            },
            duplicate: true,
            outboxId: existingOutbox?.id,
            outboxStatus: existingOutbox?.status,
            approvalCheckpointId: existingCheckpoint?.id,
            approvalStatus: existingCheckpoint?.status,
          };
        }

        const savedEvent = await tx.event.create({
          data: {
            idempotencyKey,
            type: event.type,
            source: event.source,
            payload: event.payload as never,
            metadata: {
              ...(event.metadata || {}),
              ...(actor ? { actorId: actor.id, actorRole: actor.role } : {}),
            } as never,
            status: EventStatus.PENDING,
          },
        });

        let outboxRecord: { id: string; status: string } | null = null;
        let checkpointRecord: { id: string; status: string } | null = null;

        if (route) {
          const initialOutboxStatus = approvalEval.requiresApproval
            ? "AWAITING_APPROVAL"
            : "PENDING";

          outboxRecord = await tx.workflowOutbox.create({
            data: {
              eventId: savedEvent.id,
              workflowKey: route.workflowKey,
              targetUrl: route.targetUrl,
              idempotencyKey,
              payload: {
                eventId: savedEvent.id,
                eventType: savedEvent.type,
                source: savedEvent.source,
                workflowKey: route.workflowKey,
                idempotencyKey,
                payload: savedEvent.payload,
                metadata: savedEvent.metadata,
              } as never,
              status: initialOutboxStatus,
              attempts: 0,
              maxAttempts: route.maxAttempts,
              nextAttemptAt: new Date(),
            },
          });

          if (approvalEval.requiresApproval) {
            checkpointRecord = await tx.approvalCheckpoint.create({
              data: {
                eventId: savedEvent.id,
                outboxId: outboxRecord.id,
                workflowKey: route.workflowKey,
                reason: approvalEval.reason || "Approval required before dispatch",
                riskLevel: approvalEval.riskLevel,
                requiredRoles: approvalEval.requiredRoles,
                status: "PENDING",
                requestedBy: actor?.id,
                requestedRole: actor?.role,
                metadata: {
                  idempotencyKey,
                  eventType: savedEvent.type,
                  amount: (event.payload as Record<string, unknown>)?.amount,
                } as never,
              },
            });
          }
        }

        return {
          event: {
            id: savedEvent.id,
            idempotencyKey: savedEvent.idempotencyKey ?? undefined,
            type: savedEvent.type as EventType,
            source: savedEvent.source as EventSource,
            payload: savedEvent.payload as Record<string, unknown>,
            metadata: (savedEvent.metadata as Record<string, unknown>) ?? undefined,
            status: savedEvent.status as EventStatus,
            createdAt: savedEvent.createdAt,
          },
          duplicate: false,
          outboxId: outboxRecord?.id,
          outboxStatus: outboxRecord?.status,
          approvalCheckpointId: checkpointRecord?.id,
          approvalStatus: checkpointRecord?.status,
        };
      });
    } catch (err: unknown) {
      // Handle concurrent unique constraint race on idempotencyKey
      const prismaErr = err as { code?: string };
      if (prismaErr?.code === "P2002") {
        const existingEvent = await this.prisma.event.findUnique({
          where: { idempotencyKey },
          include: {
            outboxItems: true,
            approvalCheckpoints: true,
          },
        });
        if (existingEvent) {
          const existingOutbox = existingEvent.outboxItems?.[0];
          const existingCheckpoint = existingEvent.approvalCheckpoints?.[0];
          return {
            event: {
              id: existingEvent.id,
              idempotencyKey: existingEvent.idempotencyKey ?? undefined,
              type: existingEvent.type as EventType,
              source: existingEvent.source as EventSource,
              payload: existingEvent.payload as Record<string, unknown>,
              metadata: (existingEvent.metadata as Record<string, unknown>) ?? undefined,
              status: existingEvent.status as EventStatus,
              createdAt: existingEvent.createdAt,
            },
            duplicate: true,
            outboxId: existingOutbox?.id,
            outboxStatus: existingOutbox?.status,
            approvalCheckpointId: existingCheckpoint?.id,
            approvalStatus: existingCheckpoint?.status,
          };
        }
      }
      throw err;
    }
  }

  /**
   * Resolves a PENDING ApprovalCheckpoint. When approved by an authorized
   * actor, releases the paused WorkflowOutbox row back to PENDING while
   * preserving its original idempotencyKey.
   */
  async resolveApproval(
    checkpointId: string,
    decision: "APPROVED" | "REJECTED",
    actor: ActorContext,
    note?: string
  ) {
    return await this.prisma.$transaction(async (tx) => {
      const checkpoint = await tx.approvalCheckpoint.findUnique({
        where: { id: checkpointId },
      });

      if (!checkpoint) {
        throw new NotFoundError(`Approval checkpoint ${checkpointId} not found`);
      }

      if (!canRoleResolveApproval(actor.role, checkpoint.requiredRoles)) {
        throw new ForbiddenError(
          `Role '${actor.role}' is not authorized to resolve checkpoint '${checkpointId}' (required: ${checkpoint.requiredRoles.join(", ")})`
        );
      }

      if (checkpoint.status !== "PENDING") {
        throw new ConflictError(
          `Approval checkpoint ${checkpointId} is already ${checkpoint.status}`
        );
      }

      const now = new Date();
      const updatedCheckpoint = await tx.approvalCheckpoint.update({
        where: { id: checkpointId },
        data: {
          status: decision,
          resolvedBy: actor.id,
          resolvedRole: actor.role,
          resolutionNote: note,
          resolvedAt: now,
        },
      });

      let updatedOutbox: { id: string; status: string } | null = null;
      if (checkpoint.outboxId) {
        updatedOutbox = await tx.workflowOutbox.update({
          where: { id: checkpoint.outboxId },
          data:
            decision === "APPROVED"
              ? {
                  status: "PENDING",
                  nextAttemptAt: now,
                  lastError: null,
                }
              : {
                  status: "CANCELLED",
                  lastError: note || `Rejected by ${actor.role} (${actor.id})`,
                },
        });
      }

      const resolvedEvent = await tx.event.create({
        data: {
          idempotencyKey: `approval-resolved:${checkpointId}:${decision}`,
          type: EventType.APPROVAL_RESOLVED,
          source: EventSource.SYSTEM,
          payload: {
            checkpointId,
            outboxId: checkpoint.outboxId ?? undefined,
            decision,
            resolvedBy: actor.id,
            resolvedRole: actor.role,
            note,
          },
          metadata: {
            actorId: actor.id,
            actorRole: actor.role,
            parentEventId: checkpoint.eventId,
          },
          status: EventStatus.COMPLETED,
        },
      });

      return {
        checkpoint: updatedCheckpoint,
        outbox: updatedOutbox,
        resolvedEventId: resolvedEvent.id,
      };
    });
  }

  async listApprovals(status?: string) {
    return this.prisma.approvalCheckpoint.findMany({
      where: status ? { status } : undefined,
      orderBy: { createdAt: "desc" },
      take: 100,
    });
  }

  async listOutbox(status?: string) {
    return this.prisma.workflowOutbox.findMany({
      where: status ? { status } : undefined,
      orderBy: { createdAt: "desc" },
      take: 100,
    });
  }

  async upsertSchedule(input: {
    scheduleKey: string;
    eventType: EventType;
    workflowKey: string;
    intervalMinutes: number;
    payload?: Record<string, unknown>;
    enabled?: boolean;
    nextRunAt?: Date;
  }) {
    const nextRunAt = input.nextRunAt || new Date();
    return this.prisma.workflowSchedule.upsert({
      where: { scheduleKey: input.scheduleKey },
      update: {
        eventType: input.eventType,
        workflowKey: input.workflowKey,
        intervalMinutes: input.intervalMinutes,
        payload: (input.payload || {}) as never,
        enabled: input.enabled ?? true,
        nextRunAt,
      },
      create: {
        scheduleKey: input.scheduleKey,
        eventType: input.eventType,
        workflowKey: input.workflowKey,
        intervalMinutes: input.intervalMinutes,
        payload: (input.payload || {}) as never,
        enabled: input.enabled ?? true,
        nextRunAt,
      },
    });
  }

  async recordAudit(entry: AuditEntryInput): Promise<void> {
    try {
      await this.prisma.integrationAuditLog.create({
        data: {
          actorId: entry.actorId,
          actorRole: entry.actorRole,
          action: entry.action,
          endpoint: entry.endpoint,
          outcome: entry.outcome,
          statusCode: entry.statusCode,
          reason: entry.reason,
          metadata: (entry.metadata || {}) as never,
        },
      });
    } catch (err) {
      console.error("[OutboxService] Failed to persist IntegrationAuditLog:", err);
    }
  }
}
