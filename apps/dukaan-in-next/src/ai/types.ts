// src/ai/types.ts

/** Core interfaces for the autonomous agent framework */
export interface Tool<Input = any, Output = any> {
  /** Unique identifier for the tool */
  name: string;
  /** Human‑readable description used for tool selection */
  description: string;
  /** JSON schema describing the expected input */
  inputSchema: Record<string, any>;
  /** Example payload for documentation */
  exampleInput: Input;
  /** Example output for documentation */
  exampleOutput: Output;
  /** The function that actually runs the tool */
  handler: (input: Input) => Promise<Output>;
}

/** The agent’s internal thought */
export interface Thought {
  /** Natural‑language reasoning */
  reasoning: string;
  /** Optional plan steps */
  plan?: string[];
}

/** Action that the agent decides to take */
export interface Action {
  /** Name of the tool to invoke */
  toolName: string;
  /** Payload that conforms to the tool’s input schema */
  parameters: any;
}

/** Result coming back from a tool execution */
export interface Observation {
  /** The raw output from the tool */
  result: any;
  /** If the tool failed, an error message */
  error?: string;
}

import type { ExecutionGuardContext } from "@dukaanmitra/workflow-guard";

/** Configuration for a worker instance */
export interface AgentConfig {
  /** Maximum REACT iterations before aborting */
  maxIterations?: number;
  /** Upper bound on estimated token cost (USD) */
  costCapUsd?: number;
  /** Optional identifier for logging */
  agentId?: string;
  /** Optional inherited execution guard context */
  guardContext?: Partial<ExecutionGuardContext>;
  /** Number of identical (toolName, parametersHash) calls before tripping circuit breaker (default: 3) */
  toolLoopThreshold?: number;
  /** Tenant shop ID for scoped episodic memory and approval feedback */
  shopId?: string;
  /** User ID for scoped ai_history persistence */
  userId?: string;
  /** Shared MemoryManager instance */
  memory?: any;
  /** Hard cap on chained re-prompts per run */
  maxChainedReprompts?: number;
  /** Previously rejected proposal/action fingerprints that must not be repeated */
  rejectedFingerprints?: string[];
  /** Optional custom LLM invoker for deterministic unit testing */
  llmInvoker?: (context: string[], mode: "thought" | "action") => Promise<{ data: any; cost: number }>;
}
