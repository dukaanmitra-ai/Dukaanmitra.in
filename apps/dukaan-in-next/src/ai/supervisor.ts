// src/ai/supervisor.ts

import { AgentWorker } from "./agentWorker";
import { MemoryManager, type MemoryManagerOptions } from "./memoryManager";
import { type AgentConfig } from "./types";
import {
  advanceGuardContext,
  createGuardContext,
  evaluateGuard,
  logGuardAudit,
  type ExecutionGuardContext,
} from "@dukaanmitra/workflow-guard";

/**
 * AgentSupervisor decides whether a single AgentWorker can solve a request or
 * whether it needs to spawn specialist workers, sharing bounded tenant-scoped
 * episodic memory across runs.
 */
export class AgentSupervisor {
  private memory: MemoryManager;
  private readonly shopId?: string;
  private readonly userId?: string;

  constructor(options?: MemoryManagerOptions & { memory?: MemoryManager }) {
    this.shopId = options?.shopId;
    this.userId = options?.userId;
    this.memory =
      options?.memory ??
      new MemoryManager({
        shopId: options?.shopId,
        userId: options?.userId,
        adapter: options?.adapter,
        firestoreDb: options?.firestoreDb,
      });
  }

  getMemory(): MemoryManager {
    return this.memory;
  }

  /**
   * Handle a user prompt and return the final answer, seeding the worker with
   * shared tenant-scoped episodic memory and propagating inherited guardContext
   * (depth, visitedNodes, remainingBudgetUsd) into every spawned child AgentWorker.
   */
  async handle(
    prompt: string,
    optionsOrGuard?: Partial<AgentConfig> | Partial<ExecutionGuardContext>,
  ): Promise<string> {
    const isDirectGuardContext =
      optionsOrGuard !== undefined &&
      ("correlationId" in optionsOrGuard ||
        "depth" in optionsOrGuard ||
        "maxDepth" in optionsOrGuard ||
        "visitedNodes" in optionsOrGuard ||
        "remainingBudgetUsd" in optionsOrGuard ||
        "causationId" in optionsOrGuard);
    const overrides: Partial<AgentConfig> = isDirectGuardContext
      ? {}
      : ((optionsOrGuard as Partial<AgentConfig>) ?? {});
    const parentGuardContext: Partial<ExecutionGuardContext> | undefined = isDirectGuardContext
      ? (optionsOrGuard as Partial<ExecutionGuardContext>)
      : overrides.guardContext;

    const guardCtx = createGuardContext(parentGuardContext, { mode: "agent" });
    const decision = evaluateGuard(guardCtx, "supervisor:handle", { mode: "agent" });
    if (!decision.allowed) {
      if (decision.auditEvent) {
        logGuardAudit(decision.auditEvent);
      }
      return `Escalation [${decision.reason}]: ${decision.message ?? "Blocked by recursion guard."}`;
    }

    const childGuard = advanceGuardContext(decision.context, "supervisor:handle", {
      causationId: `supervisor-${Date.now()}`,
      mode: "agent",
    });

    await this.memory.loadEpisodic();
    const worker = new AgentWorker({
      agentId: `supervisor-${Date.now()}`,
      shopId: overrides.shopId ?? this.shopId,
      userId: overrides.userId ?? this.userId,
      memory: this.memory,
      ...overrides,
      guardContext: childGuard,
      costCapUsd: overrides.costCapUsd ?? childGuard.remainingBudgetUsd,
    });
    const answer = await worker.run(prompt, childGuard);
    return answer;
  }
}
