import assert from "assert";
import http from "http";
import { spawnSync } from "child_process";
import path from "path";
import express from "express";
import { ConfigurationError, validateRuntimeConfig } from "../src/core/config/runtime-config";
import { EventStore } from "../src/core/events/event-store";
import { EventRouter } from "../src/core/events/event-router";
import { EventStatus, EventType } from "../src/core/events/types";
import { OutboxService } from "../src/core/outbox/outbox.service";
import { OutboxWorker } from "../src/core/outbox/outbox-worker";
import { signHmacSha256, verifyHmacSha256 } from "../src/core/outbox/rbac";
import { createIntegrationRoutes } from "../src/api/routes/integration.routes";
import { publishServerEvent } from "../../dukaan-in-next/src/lib/services/server-event-publisher";

/**
 * In-memory PostgreSQL-semantics Prisma mock for deterministic verification of
 * transactional outbox, unique idempotencyKey constraints, FOR UPDATE SKIP LOCKED
 * queries, approval checkpoints, schedules, and audit logs.
 */
function createMockPrisma() {
  let seq = 1;
  const nextId = (prefix: string) => `${prefix}_${seq++}`;

  const events: Array<Record<string, unknown>> = [];
  const outboxItems: Array<Record<string, unknown>> = [];
  const checkpoints: Array<Record<string, unknown>> = [];
  const schedules: Array<Record<string, unknown>> = [];
  const auditLogs: Array<Record<string, unknown>> = [];
  const rawQueries: string[] = [];

  const txClient: Record<string, unknown> = {
    event: {
      findUnique: async ({
        where,
        include,
      }: {
        where: { id?: string; idempotencyKey?: string };
        include?: { outboxItems?: boolean; approvalCheckpoints?: boolean };
      }) => {
        const found = events.find(
          (e) =>
            (where.id && e.id === where.id) ||
            (where.idempotencyKey && e.idempotencyKey === where.idempotencyKey)
        );
        if (!found) return null;
        if (!include) return { ...found };
        return {
          ...found,
          outboxItems: include.outboxItems
            ? outboxItems.filter((o) => o.eventId === found.id)
            : undefined,
          approvalCheckpoints: include.approvalCheckpoints
            ? checkpoints.filter((c) => c.eventId === found.id)
            : undefined,
        };
      },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        if (data.idempotencyKey && events.some((e) => e.idempotencyKey === data.idempotencyKey)) {
          const err = new Error("Unique constraint failed on idempotencyKey") as Error & {
            code?: string;
          };
          err.code = "P2002";
          throw err;
        }
        const row = {
          id: nextId("evt"),
          createdAt: new Date(),
          updatedAt: new Date(),
          ...data,
        };
        events.push(row);
        return { ...row };
      },
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const found = events.find((e) => e.id === where.id);
        if (!found) throw new Error(`Event ${where.id} not found`);
        Object.assign(found, data, { updatedAt: new Date() });
        return { ...found };
      },
      findMany: async ({ where }: { where?: { type?: string } } = {}) =>
        events.filter((e) => !where?.type || e.type === where.type),
    },
    workflowOutbox: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        if (
          data.idempotencyKey &&
          outboxItems.some((o) => o.idempotencyKey === data.idempotencyKey)
        ) {
          const err = new Error(
            "Unique constraint failed on WorkflowOutbox.idempotencyKey"
          ) as Error & { code?: string };
          err.code = "P2002";
          throw err;
        }
        const row = {
          id: nextId("obx"),
          createdAt: new Date(),
          updatedAt: new Date(),
          attempts: 0,
          maxAttempts: 5,
          nextAttemptAt: new Date(),
          ...data,
        };
        outboxItems.push(row);
        return { ...row };
      },
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const found = outboxItems.find((o) => o.id === where.id);
        if (!found) throw new Error(`Outbox ${where.id} not found`);
        Object.assign(found, data, { updatedAt: new Date() });
        return { ...found };
      },
      findMany: async ({ where }: { where?: { status?: string } } = {}) =>
        outboxItems.filter((o) => !where?.status || o.status === where.status),
    },
    approvalCheckpoint: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        const found = checkpoints.find((c) => c.id === where.id);
        return found ? { ...found } : null;
      },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const row = {
          id: nextId("chk"),
          createdAt: new Date(),
          updatedAt: new Date(),
          ...data,
        };
        checkpoints.push(row);
        return { ...row };
      },
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const found = checkpoints.find((c) => c.id === where.id);
        if (!found) throw new Error(`Checkpoint ${where.id} not found`);
        Object.assign(found, data, { updatedAt: new Date() });
        return { ...found };
      },
      findMany: async ({ where }: { where?: { status?: string } } = {}) =>
        checkpoints.filter((c) => !where?.status || c.status === where.status),
    },
    workflowSchedule: {
      upsert: async ({
        where,
        update,
        create,
      }: {
        where: { scheduleKey: string };
        update: Record<string, unknown>;
        create: Record<string, unknown>;
      }) => {
        const existing = schedules.find((s) => s.scheduleKey === where.scheduleKey);
        if (existing) {
          Object.assign(existing, update, { updatedAt: new Date() });
          return { ...existing };
        }
        const row = {
          id: nextId("sch"),
          createdAt: new Date(),
          updatedAt: new Date(),
          ...create,
        };
        schedules.push(row);
        return { ...row };
      },
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const found = schedules.find((s) => s.id === where.id);
        if (!found) throw new Error(`Schedule ${where.id} not found`);
        Object.assign(found, data, { updatedAt: new Date() });
        return { ...found };
      },
    },
    integrationAuditLog: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const row = {
          id: nextId("aud"),
          createdAt: new Date(),
          ...data,
        };
        auditLogs.push(row);
        return { ...row };
      },
    },
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join("?");
      rawQueries.push(sql);

      if (sql.includes('"WorkflowOutbox"') && sql.includes("FOR UPDATE SKIP LOCKED")) {
        const limit = Number(values[0] || 10);
        const workerId = String(values[1] || "worker");
        const now = new Date();
        const due = outboxItems
          .filter(
            (o) =>
              o.status === "PENDING" &&
              new Date(o.nextAttemptAt as string | Date).getTime() <= now.getTime()
          )
          .slice(0, limit);
        for (const row of due) {
          row.status = "PROCESSING";
          row.lockedAt = now;
          row.lockedBy = workerId;
          row.attempts = Number(row.attempts ?? 0) + 1;
          row.updatedAt = now;
        }
        return due.map((r) => ({ ...r }));
      }

      if (sql.includes('"WorkflowSchedule"') && sql.includes("FOR UPDATE SKIP LOCKED")) {
        const now = values[0] instanceof Date ? values[0] : new Date();
        const limit = Number(values[1] || 10);
        return schedules
          .filter(
            (s) => s.enabled && new Date(s.nextRunAt as string | Date).getTime() <= now.getTime()
          )
          .slice(0, limit)
          .map((s) => ({ ...s }));
      }

      return [];
    },
  };

  txClient.$transaction = async (fn: (tx: unknown) => Promise<unknown>) => fn(txClient);

  return {
    prisma: txClient as never,
    state: { events, outboxItems, checkpoints, schedules, auditLogs, rawQueries },
  };
}

async function startServer(
  app: express.Express
): Promise<{ server: http.Server; baseUrl: string }> {
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => {
      const addr = server.address() as { port: number };
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function runTests() {
  console.log("🧪 Starting Postgres Transactional Outbox & n8n Dispatcher Test Suite...\n");

  // ───────────────────────────────────────────────────────────────────────────
  // 1. Fail-fast startup validation in production without valid DATABASE_URL
  // ───────────────────────────────────────────────────────────────────────────
  console.log(
    "1️⃣ Testing fail-fast production startup validation (no silent InMemoryQueue fallback)..."
  );
  assert.throws(
    () => validateRuntimeConfig({ NODE_ENV: "production" }),
    (err: unknown) => err instanceof ConfigurationError && err.message.includes("DATABASE_URL"),
    "Production without DATABASE_URL must throw ConfigurationError"
  );
  assert.throws(
    () =>
      validateRuntimeConfig({
        NODE_ENV: "production",
        DATABASE_URL: "postgresql://user:pass@localhost:5432/db",
        QUEUE_MODE: "memory",
      }),
    (err: unknown) => err instanceof ConfigurationError && err.message.includes("forbidden"),
    "Production with QUEUE_MODE=memory must throw ConfigurationError"
  );
  const devCfg = validateRuntimeConfig({
    NODE_ENV: "development",
    ALLOW_IN_MEMORY_DEV: "true",
  });
  assert.strictEqual(devCfg.useMemoryStore, true);
  assert.strictEqual(devCfg.useMemoryQueue, true);

  // Verify actual compiled entrypoint exits non-zero in production without DATABASE_URL
  const distIndexPath = path.resolve(__dirname, "../dist/index.js");
  const prodSpawn = spawnSync(process.execPath, [distIndexPath], {
    env: {
      PATH: process.env.PATH || "",
      NODE_ENV: "production",
    },
    encoding: "utf8",
    timeout: 5000,
  });
  assert.notStrictEqual(
    prodSpawn.status,
    0,
    "core-engine must exit non-zero in production without DATABASE_URL"
  );
  assert(
    (prodSpawn.stderr + prodSpawn.stdout).includes("DATABASE_URL"),
    `Expected DATABASE_URL configuration error, got: ${prodSpawn.stderr}`
  );
  console.log(
    "   ✓ Production startup fails fast with clear DATABASE_URL error instead of InMemoryQueue fallback"
  );

  // ───────────────────────────────────────────────────────────────────────────
  // Setup mock n8n webhook receiver + core-engine /integrations Express server
  // ───────────────────────────────────────────────────────────────────────────
  const WEBHOOK_SECRET = "test-n8n-webhook-secret";
  const SERVICE_TOKEN = "test-service-token";
  const HMAC_SECRET = "test-integration-hmac-secret";

  let mockN8nStatus = 200;
  const receivedN8nRequests: Array<{
    url: string;
    headers: http.IncomingHttpHeaders;
    rawBody: string;
    json: unknown;
  }> = [];

  const n8nApp = express();
  n8nApp.use(
    express.json({
      verify: (req, _res, buf) => {
        (req as express.Request & { rawBody?: string }).rawBody = buf.toString("utf8");
      },
    })
  );
  n8nApp.post("/webhook/:workflow", (req, res) => {
    receivedN8nRequests.push({
      url: req.originalUrl,
      headers: req.headers,
      rawBody: (req as express.Request & { rawBody?: string }).rawBody || JSON.stringify(req.body),
      json: req.body,
    });
    res.status(mockN8nStatus).json({ ok: mockN8nStatus < 400 });
  });
  const n8nServer = await startServer(n8nApp);

  const { prisma, state } = createMockPrisma();
  const workflowConfig = {
    baseUrl: `${n8nServer.baseUrl}/webhook`,
    highRiskFinancialThresholdInr: 50000,
    defaultMaxAttempts: 3,
  };

  const eventStore = new EventStore(prisma, { allowMemory: false });
  const eventRouter = new EventRouter(eventStore, undefined, { allowMemoryQueue: true });
  const outboxService = new OutboxService(prisma, workflowConfig);
  const outboxWorker = new OutboxWorker(prisma, {
    webhookSecret: WEBHOOK_SECRET,
    workflowConfig,
    baseBackoffMs: 10,
  });

  // Track internal agent queue dispatch to verify existing routing is preserved
  const internalInventoryJobs: unknown[] = [];
  eventRouter.getQueue("inventory_agent")?.process(async (job) => {
    internalInventoryJobs.push(job.data);
  });

  const coreApp = express();
  coreApp.use(
    express.json({
      verify: (req, _res, buf) => {
        (req as express.Request & { rawBody?: string }).rawBody = buf.toString("utf8");
      },
    })
  );
  coreApp.use(
    "/integrations",
    createIntegrationRoutes(eventRouter, outboxService, {
      serviceToken: SERVICE_TOKEN,
      hmacSecret: HMAC_SECRET,
    })
  );
  const coreServer = await startServer(coreApp);

  try {
    // ─────────────────────────────────────────────────────────────────────────
    // 2. End-to-end server publisher (Ledger -> /integrations/events -> n8n)
    //    + Idempotency deduplication
    // ─────────────────────────────────────────────────────────────────────────
    console.log(
      "\n2️⃣ Testing server-side publisher, idempotent ingestion, and signed n8n dispatch..."
    );
    const ledgerIdempotencyKey = "ledger:shop_01:entry_101";
    const publishRes1 = await publishServerEvent(
      {
        type: "KHATA_PARSED",
        source: "APP",
        idempotencyKey: ledgerIdempotencyKey,
        actor: { id: "fin_user_1", role: "finance" },
        payload: {
          shopId: "shop_01",
          entryId: "entry_101",
          customerPhone: "+919876543210",
          amount: 1250,
          entryType: "credit",
        },
      },
      {
        coreEngineUrl: coreServer.baseUrl,
        serviceToken: SERVICE_TOKEN,
        hmacSecret: HMAC_SECRET,
      }
    );

    assert.strictEqual(publishRes1.success, true, "First publish should succeed");
    assert.strictEqual(publishRes1.status, 202);
    assert.strictEqual(publishRes1.duplicate, false);
    assert.strictEqual(state.events.length, 1);
    assert.strictEqual(state.outboxItems.length, 1);

    // Duplicate delivery with the same idempotencyKey
    const publishRes2 = await publishServerEvent(
      {
        type: "KHATA_PARSED",
        source: "APP",
        idempotencyKey: ledgerIdempotencyKey,
        actor: { id: "fin_user_1", role: "finance" },
        payload: {
          shopId: "shop_01",
          entryId: "entry_101",
          customerPhone: "+919876543210",
          amount: 1250,
          entryType: "credit",
        },
      },
      {
        coreEngineUrl: coreServer.baseUrl,
        serviceToken: SERVICE_TOKEN,
        hmacSecret: HMAC_SECRET,
      }
    );

    assert.strictEqual(publishRes2.success, true, "Duplicate publish must return success");
    assert.strictEqual(publishRes2.duplicate, true, "Duplicate flag must be true");
    assert.strictEqual(publishRes2.eventId, publishRes1.eventId);
    assert.strictEqual(state.events.length, 1, "Duplicate must not create a second Event row");
    assert.strictEqual(
      state.outboxItems.length,
      1,
      "Duplicate must not create a second WorkflowOutbox row"
    );

    // Run OutboxWorker to dispatch the pending job
    const dispatchedCount = await outboxWorker.processOnce();
    assert.strictEqual(dispatchedCount, 1);
    assert(
      state.rawQueries.some((q) => q.includes("FOR UPDATE SKIP LOCKED")),
      "OutboxWorker must claim rows with FOR UPDATE SKIP LOCKED"
    );
    assert.strictEqual(
      receivedN8nRequests.length,
      1,
      "n8n must receive exactly one webhook request"
    );

    const req1 = receivedN8nRequests[0];
    assert.strictEqual(req1.url, "/webhook/khata-parsed");
    assert.strictEqual(req1.headers["idempotency-key"], ledgerIdempotencyKey);
    assert.strictEqual(
      verifyHmacSha256(
        req1.rawBody,
        req1.headers["x-dukaanmitra-signature"] as string,
        WEBHOOK_SECRET
      ),
      true,
      "Outbound n8n webhook HMAC-SHA256 signature must verify cleanly"
    );
    assert.strictEqual(state.outboxItems[0].status, "DISPATCHED");
    assert.strictEqual(state.events[0].status, EventStatus.COMPLETED);
    console.log(
      "   ✓ Ledger event persisted, deduplicated on retry, and delivered with valid HMAC + Idempotency-Key"
    );

    // ─────────────────────────────────────────────────────────────────────────
    // 3. HTTP 500 exponential backoff retries + Dead-letter without losing payload
    // ─────────────────────────────────────────────────────────────────────────
    console.log(
      "\n3️⃣ Testing HTTP 500 exponential backoff retries and DEAD_LETTERED transition..."
    );
    mockN8nStatus = 500;
    const deliveryKey = "delivery:ord_500:dispatched";
    const deliveryRes = await publishServerEvent(
      {
        type: "DELIVERY_STATUS_UPDATED",
        source: "SYSTEM",
        idempotencyKey: deliveryKey,
        actor: { id: "del_lead_1", role: "delivery_lead" },
        payload: {
          orderId: "ord_500",
          status: "OUT_FOR_DELIVERY",
          etaMinutes: 25,
        },
      },
      {
        coreEngineUrl: coreServer.baseUrl,
        serviceToken: SERVICE_TOKEN,
        hmacSecret: HMAC_SECRET,
      }
    );
    assert.strictEqual(deliveryRes.success, true);
    const failedOutbox = state.outboxItems.find((o) => o.idempotencyKey === deliveryKey)!;

    // Attempt 1 -> fails with 500 -> rescheduled with backoff
    await outboxWorker.processOnce();
    assert.strictEqual(failedOutbox.attempts, 1);
    assert.strictEqual(failedOutbox.status, "PENDING");
    assert.strictEqual(failedOutbox.lastStatusCode, 500);
    const delay1 = outboxWorker.calculateBackoffMs(1);
    const delay2 = outboxWorker.calculateBackoffMs(2);
    assert(delay2 === delay1 * 2, "Backoff must grow exponentially");

    // Force nextAttemptAt to now for deterministic test progression
    failedOutbox.nextAttemptAt = new Date(Date.now() - 1000);
    await outboxWorker.processOnce();
    assert.strictEqual(failedOutbox.attempts, 2);
    assert.strictEqual(failedOutbox.status, "PENDING");

    // Attempt 3 (maxAttempts = 3) -> transitions to DEAD_LETTERED preserving payload
    failedOutbox.nextAttemptAt = new Date(Date.now() - 1000);
    await outboxWorker.processOnce();
    assert.strictEqual(failedOutbox.attempts, 3);
    assert.strictEqual(failedOutbox.status, "DEAD_LETTERED");
    assert.strictEqual(failedOutbox.lastStatusCode, 500);
    assert.strictEqual(
      failedOutbox.payload.payload.orderId,
      "ord_500",
      "Payload must be preserved in DLQ"
    );
    console.log(
      "   ✓ Failed n8n webhook retried with exponential backoff and dead-lettered with payload intact"
    );

    // ─────────────────────────────────────────────────────────────────────────
    // 4. High-risk financial event human-in-the-loop ApprovalCheckpoint gate
    // ─────────────────────────────────────────────────────────────────────────
    console.log("\n4️⃣ Testing high-risk financial ApprovalCheckpoint pause gate & resolution...");
    mockN8nStatus = 200;
    const beforeApprovalDispatchCount = receivedN8nRequests.length;
    const highRiskKey = "ledger:shop_01:entry_high_risk_999";
    const highRiskRes = await publishServerEvent(
      {
        type: "KHATA_PARSED",
        source: "APP",
        idempotencyKey: highRiskKey,
        actor: { id: "fin_user_1", role: "finance" },
        payload: {
          shopId: "shop_01",
          entryId: "entry_high_risk_999",
          customerPhone: "+919999888877",
          amount: 75000, // exceeds 50000 threshold
          entryType: "credit",
        },
      },
      {
        coreEngineUrl: coreServer.baseUrl,
        serviceToken: SERVICE_TOKEN,
        hmacSecret: HMAC_SECRET,
      }
    );

    assert.strictEqual(highRiskRes.success, true);
    assert(
      highRiskRes.approvalCheckpointId,
      "High-risk financial event must create an ApprovalCheckpoint"
    );
    const pausedOutbox = state.outboxItems.find((o) => o.idempotencyKey === highRiskKey)!;
    assert.strictEqual(pausedOutbox.status, "AWAITING_APPROVAL");

    // Worker must NOT dispatch paused outbox row
    const dispatchedWhilePaused = await outboxWorker.processOnce();
    assert.strictEqual(dispatchedWhilePaused, 0, "Worker must not dispatch AWAITING_APPROVAL rows");
    assert.strictEqual(receivedN8nRequests.length, beforeApprovalDispatchCount);

    // Unauthorized role (sales_rep) trying to resolve checkpoint -> 403 + audit entry
    const auditCountBefore403 = state.auditLogs.length;
    const unauthResolveBody = JSON.stringify({ decision: "APPROVED", note: "Trying to bypass" });
    const unauthResolveRes = await fetch(
      `${coreServer.baseUrl}/integrations/approvals/${highRiskRes.approvalCheckpointId}/resolve`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Service-Token": SERVICE_TOKEN,
          "X-DukaanMitra-Signature": signHmacSha256(unauthResolveBody, HMAC_SECRET),
          "X-Actor-Id": "sales_1",
          "X-Actor-Role": "sales_rep",
        },
        body: unauthResolveBody,
      }
    );
    assert.strictEqual(
      unauthResolveRes.status,
      403,
      "sales_rep must receive 403 on approval resolution"
    );
    assert(
      state.auditLogs.length > auditCountBefore403 &&
        state.auditLogs[state.auditLogs.length - 1].outcome === "DENIED" &&
        state.auditLogs[state.auditLogs.length - 1].statusCode === 403,
      "Unauthorized approval attempt must record a 403 audit log"
    );

    // Authorized super_admin approves checkpoint -> releases outbox with original idempotencyKey
    const approveBody = JSON.stringify({ decision: "APPROVED", note: "Verified with merchant" });
    const approveRes = await fetch(
      `${coreServer.baseUrl}/integrations/approvals/${highRiskRes.approvalCheckpointId}/resolve`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Service-Token": SERVICE_TOKEN,
          "X-Actor-Id": "founder_1",
          "X-Actor-Role": "super_admin",
        },
        body: approveBody,
      }
    );
    assert.strictEqual(approveRes.status, 200);
    assert.strictEqual(pausedOutbox.status, "PENDING");

    const dispatchedAfterApproval = await outboxWorker.processOnce();
    assert.strictEqual(dispatchedAfterApproval, 1);
    const approvedReq = receivedN8nRequests[receivedN8nRequests.length - 1];
    assert.strictEqual(
      approvedReq.headers["idempotency-key"],
      highRiskKey,
      "Dispatched webhook after approval must preserve original idempotencyKey"
    );
    assert.strictEqual(pausedOutbox.status, "DISPATCHED");
    console.log(
      "   ✓ High-risk posting held at ApprovalCheckpoint and dispatched with original idempotencyKey after super_admin approval"
    );

    // ─────────────────────────────────────────────────────────────────────────
    // 5. Strict 5-tier RBAC enforcement on /integrations/events (HTTP 403 + audit)
    // ─────────────────────────────────────────────────────────────────────────
    console.log(
      "\n5️⃣ Testing 5-tier RBAC enforcement and audit logging on /integrations/events..."
    );
    const clientAttempt = await publishServerEvent(
      {
        type: "MRR_REPORT_SCHEDULED",
        source: "APP",
        idempotencyKey: "mrr:unauth:client",
        actor: { id: "client_42", role: "client" },
        payload: {
          scheduleKey: "mrr-monthly",
          periodStart: "2026-12-01T00:00:00Z",
          periodEnd: "2026-12-31T23:59:59Z",
        },
      },
      {
        coreEngineUrl: coreServer.baseUrl,
        serviceToken: SERVICE_TOKEN,
        hmacSecret: HMAC_SECRET,
      }
    );
    assert.strictEqual(
      clientAttempt.status,
      403,
      "client role must be blocked from MRR_REPORT_SCHEDULED"
    );
    assert.strictEqual(clientAttempt.success, false);
    const lastAudit = state.auditLogs[state.auditLogs.length - 1];
    assert.strictEqual(lastAudit.actorRole, "client");
    assert.strictEqual(lastAudit.outcome, "DENIED");
    assert.strictEqual(lastAudit.statusCode, 403);
    console.log(
      "   ✓ Unauthorized client call to finance/super_admin workflow returned HTTP 403 with audit entry"
    );

    // ─────────────────────────────────────────────────────────────────────────
    // 6. Scheduled WorkflowSchedule polling (idempotent MRR_REPORT_SCHEDULED)
    // ─────────────────────────────────────────────────────────────────────────
    console.log("\n6️⃣ Testing WorkflowSchedule cursor polling for idempotent MRR reporting...");
    const scheduledTime = new Date(Date.now() - 60_000);
    await outboxService.upsertSchedule({
      scheduleKey: "mrr-daily-report",
      eventType: EventType.MRR_REPORT_SCHEDULED,
      workflowKey: "mrr-report-scheduled",
      intervalMinutes: 1440,
      payload: { currency: "INR" },
      enabled: true,
      nextRunAt: scheduledTime,
    });

    const scheduledCount1 = await outboxWorker.pollSchedules(new Date());
    assert.strictEqual(
      scheduledCount1,
      1,
      "First poll should enqueue 1 MRR_REPORT_SCHEDULED outbox item"
    );

    // Second poll immediately after should enqueue 0 because nextRunAt advanced
    const scheduledCount2 = await outboxWorker.pollSchedules(new Date());
    assert.strictEqual(
      scheduledCount2,
      0,
      "Second poll in same window must not enqueue duplicates"
    );

    const dispatchedSchedule = await outboxWorker.processOnce();
    assert.strictEqual(dispatchedSchedule, 1);
    const mrrReq = receivedN8nRequests[receivedN8nRequests.length - 1];
    assert.strictEqual(mrrReq.url, "/webhook/mrr-report-scheduled");
    assert(
      String(mrrReq.headers["idempotency-key"]).startsWith("schedule:mrr-daily-report:"),
      "Scheduled MRR report must carry deterministic window idempotencyKey"
    );
    console.log(
      "   ✓ WorkflowSchedule enqueued one idempotent MRR_REPORT_SCHEDULED outbox job and dispatched to n8n"
    );

    // ─────────────────────────────────────────────────────────────────────────
    // 7. Existing internal agent routing preserved alongside outbox
    // ─────────────────────────────────────────────────────────────────────────
    console.log("\n7️⃣ Verifying existing internal agent routing (STORE_ONBOARDED) is preserved...");
    const onboardRes = await publishServerEvent(
      {
        type: "STORE_ONBOARDED",
        source: "APP",
        idempotencyKey: "onboard:store_777",
        actor: { id: "sales_rep_7", role: "sales_rep" },
        payload: {
          storeId: "store_777",
          phone: "+919111222333",
          storeName: "Sharma Kirana",
          templateKey: "kirana",
        },
      },
      {
        coreEngineUrl: coreServer.baseUrl,
        serviceToken: SERVICE_TOKEN,
        hmacSecret: HMAC_SECRET,
      }
    );
    assert.strictEqual(onboardRes.success, true);
    await new Promise((r) => setTimeout(r, 30));
    assert.strictEqual(
      internalInventoryJobs.length,
      1,
      "STORE_ONBOARDED must still route to internal inventory_agent"
    );
    const dispatchedOnboard = await outboxWorker.processOnce();
    assert.strictEqual(
      dispatchedOnboard,
      1,
      "STORE_ONBOARDED must also dispatch merchant onboarding handoff to n8n"
    );
    console.log(
      "   ✓ STORE_ONBOARDED routed to both internal inventory_agent and n8n merchant-onboarding-handoff"
    );

    console.log("\n🎉 ALL TRANSACTIONAL OUTBOX & N8N DISPATCHER TESTS PASSED SUCCESSFULLY!\n");
  } finally {
    outboxWorker.stop();
    await eventRouter.close();
    coreServer.server.close();
    n8nServer.server.close();
  }
}

runTests().catch((err) => {
  console.error("❌ Outbox test suite failed:", err);
  process.exit(1);
});
