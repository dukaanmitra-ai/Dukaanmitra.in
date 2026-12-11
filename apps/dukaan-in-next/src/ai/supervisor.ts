// src/ai/supervisor.ts

import { AgentWorker } from "./agentWorker";
import { MemoryManager } from "./memoryManager";
import {
  advanceGuardContext,
  createGuardContext,
  evaluateGuard,
  logGuardAudit,
  type ExecutionGuardContext,
} from "@dukaanmitra/workflow-guard";

/**
 * AgentSupervisor decides whether a single AgentWorker can solve a request or
 * whether it needs to spawn specialist workers. For now we keep it simple –
 * always use a single worker. The class is designed for future expansion
 * (e.g., task decomposition, delegating to specialist agents).
 */
export class AgentSupervisor {
  private memory: MemoryManager;

  constructor() {
    this.memory = new MemoryManager();
  }

  /**
   * Handle a user prompt and return the final answer.
   * Propagates inherited guardContext (depth, visitedNodes, remainingBudgetUsd)
   * into every spawned child AgentWorker.
   */
  async handle(
    prompt: string,
    parentGuardContext?: Partial<ExecutionGuardContext>,
  ): Promise<string> {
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

    const worker = new AgentWorker({
      agentId: `supervisor-${Date.now()}`,
      guardContext: childGuard,
      costCapUsd: childGuard.remainingBudgetUsd,
    });
    // Optionally seed the worker with shared memory – omitted for brevity.
    const answer = await worker.run(prompt, childGuard);
    return answer;
  }
}
