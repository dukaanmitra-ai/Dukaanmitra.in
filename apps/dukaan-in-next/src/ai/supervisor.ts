// src/ai/supervisor.ts

import { AgentWorker } from "./agentWorker";
import { MemoryManager, type MemoryManagerOptions } from "./memoryManager";
import { type AgentConfig } from "./types";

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
   * shared tenant-scoped episodic memory.
   */
  async handle(prompt: string, overrides?: Partial<AgentConfig>): Promise<string> {
    await this.memory.loadEpisodic();
    const worker = new AgentWorker({
      agentId: `supervisor-${Date.now()}`,
      shopId: overrides?.shopId ?? this.shopId,
      userId: overrides?.userId ?? this.userId,
      memory: this.memory,
      ...overrides,
    });
    const answer = await worker.run(prompt);
    return answer;
  }
}
