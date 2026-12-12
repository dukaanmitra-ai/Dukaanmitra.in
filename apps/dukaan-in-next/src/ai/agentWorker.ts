// src/ai/agentWorker.ts

import { Tool, Thought, Action, Observation, AgentConfig } from "./types";
import { toolRegistry } from "./toolRegistry";
import { MemoryManager } from "./memoryManager";
import { z } from "zod";
import {
  DEFAULT_TOOL_LOOP_THRESHOLD,
  ToolLoopCircuitBreaker,
  advanceGuardContext,
  createGuardContext,
  deductBudget,
  evaluateGuard,
  logGuardAudit,
  type ExecutionGuardContext,
} from "@dukaanmitra/workflow-guard";

const AI_GATEWAY_URL = (process.env.AI_GATEWAY_URL || process.env.NEXT_PUBLIC_AI_GATEWAY_URL || "http://localhost:8000").replace(/\/$/, "");

const ThoughtSchema = z.object({
  reasoning: z.string(),
  plan: z.array(z.string()).optional()
});

const ActionSchema = z.object({
  toolName: z.string(),
  parameters: z.record(z.any())
});

/** Simple JSON logger – in a real project replace with Winston/Loki etc. */
function logEvent(event: Record<string, any>) {
  if (typeof console !== "undefined") {
    console.log(JSON.stringify(event));
  }
}

/**
 * AgentWorker runs a REACT‑style loop:
 *   Thought → Action → Observation
 * It stops when the LLM returns a final answer (no action) or when limits are hit.
 */
export class AgentWorker {
  private config: {
    maxIterations: number;
    costCapUsd: number;
    agentId: string;
    toolLoopThreshold: number;
    guardContext?: Partial<ExecutionGuardContext>;
  };
  private memory: MemoryManager;
  private activeGuardContext: ExecutionGuardContext;

  constructor(config?: AgentConfig) {
    this.config = {
      maxIterations: config?.maxIterations ?? 12,
      costCapUsd: config?.costCapUsd ?? 0.01,
      agentId: config?.agentId ?? `agent-${Date.now()}`,
      toolLoopThreshold: config?.toolLoopThreshold ?? DEFAULT_TOOL_LOOP_THRESHOLD,
      guardContext: config?.guardContext,
    };
    this.memory = new MemoryManager();
    this.activeGuardContext = createGuardContext(
      {
        ...config?.guardContext,
        remainingBudgetUsd:
          config?.guardContext?.remainingBudgetUsd !== undefined
            ? Math.min(this.config.costCapUsd, config.guardContext.remainingBudgetUsd)
            : this.config.costCapUsd,
      },
      { mode: "agent" },
    );
  }

  /** Returns the current execution guard context (e.g. for spawning child workers). */
  getGuardContext(): ExecutionGuardContext {
    return {
      ...this.activeGuardContext,
      visitedNodes: [...this.activeGuardContext.visitedNodes],
    };
  }

  /** Core entry point */
  async run(
    userPrompt: string,
    parentGuardContext?: Partial<ExecutionGuardContext>,
  ): Promise<string> {
    const mergedParent = parentGuardContext ?? this.config.guardContext;
    const inheritedBudget =
      mergedParent?.remainingBudgetUsd !== undefined
        ? Math.min(this.config.costCapUsd, mergedParent.remainingBudgetUsd)
        : this.config.costCapUsd;

    const initialGuard = createGuardContext(
      {
        ...mergedParent,
        remainingBudgetUsd: inheritedBudget,
      },
      { mode: "agent" },
    );

    const nodeSignature = `agent:${this.config.agentId}`;
    const decision = evaluateGuard(initialGuard, nodeSignature, { mode: "agent" });
    if (!decision.allowed) {
      if (decision.auditEvent) {
        logGuardAudit(decision.auditEvent);
      }
      this.activeGuardContext = decision.context;
      return `Escalation [${decision.reason}]: ${decision.message ?? "Execution blocked by recursion guard."}`;
    }

    this.activeGuardContext = advanceGuardContext(decision.context, nodeSignature, {
      causationId: this.config.agentId,
      mode: "agent",
    });

    const effectiveCostCap = this.activeGuardContext.remainingBudgetUsd ?? this.config.costCapUsd;
    const circuitBreaker = new ToolLoopCircuitBreaker(this.config.toolLoopThreshold);

    let iteration = 0;
    let totalCost = 0;
    const context: string[] = [];
    // Seed context with user prompt
    context.push(`User: ${userPrompt}`);

    while (iteration < this.config.maxIterations) {
      iteration++;
      // -----------------------------------------------------------------
      // 1️⃣ Thought – ask the LLM to reason about the next step.
      // -----------------------------------------------------------------
      let thought: Thought;
      try {
        const result = await this.invokeLLMWithRetry(context, "thought");
        thought = result.data as Thought;
        totalCost += result.cost;
        this.activeGuardContext = deductBudget(this.activeGuardContext, result.cost);
      } catch (error: any) {
        logEvent({ type: "error", agentId: this.config.agentId, iteration, message: "Thought generation failed", error: error.message });
        return "Sorry, I encountered an internal error reasoning about your request.";
      }

      if (
        totalCost > effectiveCostCap ||
        (this.activeGuardContext.remainingBudgetUsd !== undefined &&
          this.activeGuardContext.remainingBudgetUsd <= 0)
      ) {
        const limitMsg = `Cost limit reached (${totalCost.toFixed(4)} USD, BUDGET_EXHAUSTED). Stopping execution.`;
        logGuardAudit({
          eventType: "CIRCUIT_OPEN",
          reason: "BUDGET_EXHAUSTED",
          correlationId: this.activeGuardContext.correlationId,
          causationId: this.activeGuardContext.causationId,
          depth: this.activeGuardContext.depth,
          maxDepth: this.activeGuardContext.maxDepth,
          nodeSignature,
          remainingBudgetUsd: this.activeGuardContext.remainingBudgetUsd,
          timestamp: new Date().toISOString(),
        });
        logEvent({ type: "cost_limit", agentId: this.config.agentId, message: limitMsg });
        return limitMsg;
      }

      logEvent({
        type: "thought",
        agentId: this.config.agentId,
        iteration,
        reasoning: thought.reasoning,
        plan: thought.plan,
      });
      this.memory.setWorking("lastThought", thought);

      // If the LLM decided to finish, it will not provide an action field.
      if (!thought.plan || thought.plan.length === 0) {
        logEvent({ type: "final", agentId: this.config.agentId, answer: thought.reasoning, totalCost });
        return thought.reasoning;
      }

      // -----------------------------------------------------------------
      // 2️⃣ Action – LLM chooses a tool and parameters.
      // -----------------------------------------------------------------
      let action: Action;
      try {
        const result = await this.invokeLLMWithRetry(context, "action");
        action = result.data as Action;
        totalCost += result.cost;
        this.activeGuardContext = deductBudget(this.activeGuardContext, result.cost);
      } catch (error: any) {
        logEvent({ type: "error", agentId: this.config.agentId, iteration, message: "Action generation failed", error: error.message });
        return "Sorry, I encountered an internal error trying to determine the next action.";
      }

      logEvent({ type: "action", agentId: this.config.agentId, iteration, action });

      // Tool-loop circuit breaker check before executing tool
      const loopCheck = circuitBreaker.recordAndCheck(
        action.toolName,
        action.parameters,
        this.activeGuardContext,
      );
      if (loopCheck.tripped) {
        if (loopCheck.auditEvent) {
          logGuardAudit(loopCheck.auditEvent);
        }
        const escalationMsg = `Escalation [CIRCUIT_OPEN]: Tool "${action.toolName}" repeated with identical parameters ${loopCheck.count} times. Execution halted for human review.`;
        logEvent({
          type: "circuit_open",
          agentId: this.config.agentId,
          correlationId: this.activeGuardContext.correlationId,
          iteration,
          tool: action.toolName,
          signature: loopCheck.signature,
        });
        return escalationMsg;
      }

      const tool = toolRegistry.get(action.toolName);
      if (!tool) {
        const err = `Tool \"${action.toolName}\" not found`;
        logEvent({ type: "error", agentId: this.config.agentId, iteration, error: err });
        return err;
      }

      // -----------------------------------------------------------------
      // 3️⃣ Observation – Execute the tool safely.
      // -----------------------------------------------------------------
      let observation: Observation;
      try {
        const result = await tool.handler(action.parameters);
        observation = { result };
      } catch (e: any) {
        observation = { result: null, error: e.message };
        logEvent({ type: "tool_error", agentId: this.config.agentId, iteration, tool: tool.name, error: e.message });
      }
      logEvent({ type: "observation", agentId: this.config.agentId, iteration, tool: tool.name, observation });

      context.push(`Tool ${tool.name} output: ${JSON.stringify(observation)}`);

      if (
        totalCost > effectiveCostCap ||
        (this.activeGuardContext.remainingBudgetUsd !== undefined &&
          this.activeGuardContext.remainingBudgetUsd <= 0)
      ) {
        const limitMsg = `Cost limit reached (${totalCost.toFixed(4)} USD, BUDGET_EXHAUSTED). Stopping execution.`;
        logGuardAudit({
          eventType: "CIRCUIT_OPEN",
          reason: "BUDGET_EXHAUSTED",
          correlationId: this.activeGuardContext.correlationId,
          causationId: this.activeGuardContext.causationId,
          depth: this.activeGuardContext.depth,
          maxDepth: this.activeGuardContext.maxDepth,
          nodeSignature,
          remainingBudgetUsd: this.activeGuardContext.remainingBudgetUsd,
          timestamp: new Date().toISOString(),
        });
        logEvent({ type: "cost_limit", agentId: this.config.agentId, message: limitMsg });
        return limitMsg;
      }
    }

    const timeoutMsg = `Reached max iterations (${this.config.maxIterations}) without a final answer.`;
    logEvent({ type: "timeout", agentId: this.config.agentId, message: timeoutMsg });
    return timeoutMsg;
  }

  /**
   * Circuit breaker implementation for LLM invocation
   */
  private async invokeLLMWithRetry(context: string[], mode: "thought" | "action"): Promise<{ data: any, cost: number }> {
    let attempts = 0;
    while (attempts < 3) {
      try {
        return await this.invokeLLM(context, mode);
      } catch (error: any) {
        attempts++;
        logEvent({ type: "llm_retry", agentId: this.config.agentId, attempt: attempts, error: error.message });
        if (attempts >= 3) {
          throw new Error(`LLM call failed after 3 attempts: ${error.message}`);
        }
        await new Promise(res => setTimeout(res, 1000 * attempts));
      }
    }
    throw new Error("invokeLLMWithRetry failed");
  }

  /**
   * Invokes the shared Groq gateway (/v1/agents/run) without direct client API keys.
   */
  private async invokeLLM(context: string[], mode: "thought" | "action"): Promise<{ data: any, cost: number }> {
    const prompt = `You are an autonomous AI agent.
Available tools: ${toolRegistry.list().join(", ")}.

Conversation History:
${context.join("\n")}

Respond strictly as JSON for mode "${mode}".
${mode === "thought" ? 'Schema: {"reasoning": string, "plan"?: string[]}' : 'Schema: {"toolName": string, "parameters": object}'}`;

    const schema = mode === "thought" ? ThoughtSchema : ActionSchema;

    const response = await fetch(`${AI_GATEWAY_URL}/v1/agents/run`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        agent: "shopping",
        question: prompt,
        tenant_id: this.config.agentId,
        user_id: this.config.agentId,
        role: "sales_rep",
        context: {
          mode,
          source: "dukaan-in-next",
          expected_schema: mode,
        },
      }),
    });

    if (!response.ok) {
      throw new Error(`Groq gateway error (${response.status}): ${await response.text()}`);
    }

    const gatewayJson: any = await response.json();
    const rec = gatewayJson?.recommendation;
    const rawPayload = rec?.structured_payload || {};
    let parsedOutput: any = null;

    if (mode === "thought" && typeof rawPayload.reasoning === "string") {
      parsedOutput = { reasoning: rawPayload.reasoning, plan: rawPayload.plan };
    } else if (mode === "action" && typeof rawPayload.toolName === "string") {
      parsedOutput = { toolName: rawPayload.toolName, parameters: rawPayload.parameters || {} };
    } else if (typeof rec?.recommendation === "string") {
      try {
        parsedOutput = JSON.parse(rec.recommendation);
      } catch {
        parsedOutput = mode === "thought"
          ? { reasoning: rec.recommendation, plan: [] }
          : { toolName: "", parameters: {} };
      }
    }

    const validated = schema.parse(parsedOutput);
    const estimatedInputTokens = Math.ceil(prompt.length / 4);
    const estimatedOutputTokens = Math.ceil(JSON.stringify(validated).length / 4);
    // Rough Groq Llama-3.3-70b pricing estimate
    const cost = (estimatedInputTokens * 0.00000059) + (estimatedOutputTokens * 0.00000079);

    logEvent({
      type: "llm_usage",
      agentId: this.config.agentId,
      model: rawPayload.model || "llama-3.3-70b-versatile",
      provider: rawPayload.provider || "groq",
      usage: { inputTokens: estimatedInputTokens, outputTokens: estimatedOutputTokens },
      cost,
    });

    return { data: validated, cost };
  }
}
