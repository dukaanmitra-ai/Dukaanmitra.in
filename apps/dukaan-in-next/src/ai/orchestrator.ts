
import { AgentWorker } from "./agentWorker";
import { DeterministicAgent } from "./free/deterministic-agent";
import { AgentInput, AgentOutput } from "./schemas";
import { ai } from "./genkit";
import {
  advanceGuardContext,
  createGuardContext,
  evaluateGuard,
  logGuardAudit,
  type ExecutionGuardContext,
} from "@dukaanmitra/workflow-guard";

/**
 * Orchestrator: The brain that decides which agent should handle the task.
 * It prioritizes "Model-Free" (Deterministic) agents for common tasks
 * to ensure free/low-cost and fast services.
 */
export class Orchestrator {
  /**
   * Main entry point for any agent task.
   */
  public static async execute(
    input: AgentInput,
    parentGuardContext?: Partial<ExecutionGuardContext>,
  ): Promise<AgentOutput> {
    console.log(`[Orchestrator] Processing request: "${input.query}"`);

    const rawGuard = parentGuardContext ?? input.guardContext;
    const guardCtx = createGuardContext(rawGuard, { mode: "agent" });
    const decision = evaluateGuard(guardCtx, "orchestrator:execute", { mode: "agent" });
    if (!decision.allowed) {
      if (decision.auditEvent) {
        logGuardAudit(decision.auditEvent);
      }
      return {
        intent: 'unknown',
        confidence: 0,
        response: `Escalation [${decision.reason}]: ${decision.message ?? "Blocked by recursion guard."}`,
        escalate: true,
      };
    }

    // 1. Try Deterministic Agent (Free/Local)
    const deterministicResult = await DeterministicAgent.process(input);
    if (deterministicResult && deterministicResult.confidence > 0.9) {
      console.log(`[Orchestrator] Handled by DeterministicAgent (Model-Free)`);
      return deterministicResult;
    }

    // 2. Fallback to AI Agent (Reasoning required)
    console.log(`[Orchestrator] Falling back to AI Agent Worker`);
    const childGuard = advanceGuardContext(decision.context, "orchestrator:execute", {
      causationId: `orchestrator-${Date.now()}`,
      mode: "agent",
    });
    const worker = new AgentWorker({
      agentId: `orchestrator-${Date.now()}`,
      guardContext: childGuard,
      costCapUsd: childGuard.remainingBudgetUsd,
    });
    const aiResponse = await worker.run(input.query, childGuard);

    // Convert worker string response to AgentOutput structure
    return {
      intent: 'unknown',
      confidence: 0.8,
      response: aiResponse,
      escalate:
        aiResponse.includes("error") ||
        aiResponse.includes("limit") ||
        aiResponse.includes("CIRCUIT_OPEN") ||
        aiResponse.includes("MAX_DEPTH_EXCEEDED") ||
        aiResponse.includes("CYCLE_DETECTED") ||
        aiResponse.includes("BUDGET_EXHAUSTED"),
    };
  }
}
