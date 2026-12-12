/**
 * @dukaanmitra/workflow-guard
 *
 * Shared in-process recursion guard, hop-cap, cycle-detection, budget-inheritance,
 * and tool-loop circuit-breaker middleware.
 *
 * Zero external network/Redis dependencies — works identically in Node.js,
 * InMemoryQueue mode, and browser/client-side event buses.
 */

export const DEFAULT_EVENT_MAX_DEPTH = 5;
export const DEFAULT_AGENT_MAX_DEPTH = 3;
export const HARD_MAX_DEPTH_CEILING = 10;
export const DEFAULT_TOOL_LOOP_THRESHOLD = 3;

export type GuardMode = 'event' | 'agent';

export type GuardBlockReason =
  | 'MAX_DEPTH_EXCEEDED'
  | 'CYCLE_DETECTED'
  | 'BUDGET_EXHAUSTED'
  | 'CIRCUIT_OPEN';

export interface ExecutionGuardContext {
  correlationId: string;
  causationId?: string;
  depth: number;
  maxDepth: number;
  visitedNodes: string[];
  remainingBudgetUsd?: number;
}

export interface GuardAuditEvent {
  eventType: 'CIRCUIT_OPEN' | 'GUARD_BLOCKED';
  reason: GuardBlockReason;
  correlationId: string;
  causationId?: string;
  depth: number;
  maxDepth: number;
  nodeSignature: string;
  remainingBudgetUsd?: number;
  timestamp: string;
}

export interface GuardDecision {
  allowed: boolean;
  reason: 'ALLOWED' | GuardBlockReason;
  context: ExecutionGuardContext;
  auditEvent?: GuardAuditEvent;
  message?: string;
}

export interface GuardOptions {
  mode?: GuardMode;
  estimatedCostUsd?: number;
}

export interface AdvanceGuardOptions {
  causationId?: string;
  costDeductedUsd?: number;
  mode?: GuardMode;
  additionalNodes?: string[];
}

/**
 * Generates a UUID v4 without requiring Node-only imports (works in browser & Node).
 */
export function generateCorrelationId(): string {
  const g = globalThis as unknown as { crypto?: { randomUUID?: () => string } };
  if (g.crypto && typeof g.crypto.randomUUID === 'function') {
    return g.crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/**
 * Clamps maxDepth to [1, HARD_MAX_DEPTH_CEILING (10)], applying mode default when omitted.
 */
export function normalizeMaxDepth(maxDepth?: number, mode: GuardMode = 'event'): number {
  const fallback = mode === 'agent' ? DEFAULT_AGENT_MAX_DEPTH : DEFAULT_EVENT_MAX_DEPTH;
  if (typeof maxDepth !== 'number' || !Number.isFinite(maxDepth)) {
    return fallback;
  }
  const intVal = Math.floor(maxDepth);
  if (intVal < 1) return 1;
  if (intVal > HARD_MAX_DEPTH_CEILING) return HARD_MAX_DEPTH_CEILING;
  return intVal;
}

/**
 * Initializes or normalizes an ExecutionGuardContext with safe defaults.
 * Backward compatible with callers that omit guardContext.
 */
export function createGuardContext(
  partial?: Partial<ExecutionGuardContext> | null,
  options?: { mode?: GuardMode },
): ExecutionGuardContext {
  const mode = options?.mode ?? 'event';
  const depth =
    typeof partial?.depth === 'number' && Number.isFinite(partial.depth) && partial.depth >= 0
      ? Math.floor(partial.depth)
      : 0;
  const maxDepth = normalizeMaxDepth(partial?.maxDepth, mode);
  const visitedNodes = Array.isArray(partial?.visitedNodes)
    ? partial.visitedNodes.filter((n): n is string => typeof n === 'string')
    : [];

  const ctx: ExecutionGuardContext = {
    correlationId:
      typeof partial?.correlationId === 'string' && partial.correlationId.trim().length > 0
        ? partial.correlationId
        : generateCorrelationId(),
    depth,
    maxDepth,
    visitedNodes: [...visitedNodes],
  };

  if (typeof partial?.causationId === 'string' && partial.causationId.length > 0) {
    ctx.causationId = partial.causationId;
  }

  if (
    typeof partial?.remainingBudgetUsd === 'number' &&
    Number.isFinite(partial.remainingBudgetUsd)
  ) {
    ctx.remainingBudgetUsd = Math.max(0, Number(partial.remainingBudgetUsd.toFixed(8)));
  }

  return ctx;
}

/**
 * Emits a PII-safe structured audit log for any blocked hop or tripped circuit breaker.
 * Never logs raw payloads, customer phone numbers, or financial amounts.
 */
export function logGuardAudit(auditEvent: GuardAuditEvent): void {
  const safeEntry: Record<string, unknown> = {
    eventType: auditEvent.eventType,
    reason: auditEvent.reason,
    correlationId: auditEvent.correlationId,
    causationId: auditEvent.causationId ?? null,
    depth: auditEvent.depth,
    maxDepth: auditEvent.maxDepth,
    nodeSignature: auditEvent.nodeSignature,
    timestamp: auditEvent.timestamp,
  };
  if (auditEvent.remainingBudgetUsd !== undefined) {
    safeEntry.remainingBudgetUsd = auditEvent.remainingBudgetUsd;
  }
  if (typeof console !== 'undefined' && typeof console.warn === 'function') {
    console.warn(`[WorkflowGuard] ${JSON.stringify(safeEntry)}`);
  }
}

/**
 * Evaluates whether executing `nodeSignature` under `rawContext` is permitted.
 * Checks:
 *  1. Depth limit (`depth >= maxDepth` -> `MAX_DEPTH_EXCEEDED`)
 *  2. Cycle detection (`visitedNodes.includes(nodeSignature)` -> `CYCLE_DETECTED`)
 *  3. Inherited spend budget (`remainingBudgetUsd <= 0` or `estimatedCostUsd > remainingBudgetUsd` -> `BUDGET_EXHAUSTED`)
 */
export function evaluateGuard(
  rawContext: Partial<ExecutionGuardContext> | null | undefined,
  nodeSignature: string,
  options?: GuardOptions,
): GuardDecision {
  const mode = options?.mode ?? 'event';
  const ctx = createGuardContext(rawContext, { mode });
  const now = new Date().toISOString();

  if (ctx.depth >= ctx.maxDepth) {
    const auditEvent: GuardAuditEvent = {
      eventType: 'CIRCUIT_OPEN',
      reason: 'MAX_DEPTH_EXCEEDED',
      correlationId: ctx.correlationId,
      causationId: ctx.causationId,
      depth: ctx.depth,
      maxDepth: ctx.maxDepth,
      nodeSignature,
      remainingBudgetUsd: ctx.remainingBudgetUsd,
      timestamp: now,
    };
    return {
      allowed: false,
      reason: 'MAX_DEPTH_EXCEEDED',
      context: ctx,
      auditEvent,
      message: `Recursion guard blocked '${nodeSignature}': depth ${ctx.depth} reached maxDepth ${ctx.maxDepth} (MAX_DEPTH_EXCEEDED).`,
    };
  }

  if (ctx.visitedNodes.includes(nodeSignature)) {
    const auditEvent: GuardAuditEvent = {
      eventType: 'CIRCUIT_OPEN',
      reason: 'CYCLE_DETECTED',
      correlationId: ctx.correlationId,
      causationId: ctx.causationId,
      depth: ctx.depth,
      maxDepth: ctx.maxDepth,
      nodeSignature,
      remainingBudgetUsd: ctx.remainingBudgetUsd,
      timestamp: now,
    };
    return {
      allowed: false,
      reason: 'CYCLE_DETECTED',
      context: ctx,
      auditEvent,
      message: `Recursion guard blocked '${nodeSignature}': node already visited in lineage (CYCLE_DETECTED).`,
    };
  }

  if (ctx.remainingBudgetUsd !== undefined) {
    const estimated = options?.estimatedCostUsd ?? 0;
    if (ctx.remainingBudgetUsd <= 0 || (estimated > 0 && estimated > ctx.remainingBudgetUsd)) {
      const auditEvent: GuardAuditEvent = {
        eventType: 'CIRCUIT_OPEN',
        reason: 'BUDGET_EXHAUSTED',
        correlationId: ctx.correlationId,
        causationId: ctx.causationId,
        depth: ctx.depth,
        maxDepth: ctx.maxDepth,
        nodeSignature,
        remainingBudgetUsd: ctx.remainingBudgetUsd,
        timestamp: now,
      };
      return {
        allowed: false,
        reason: 'BUDGET_EXHAUSTED',
        context: ctx,
        auditEvent,
        message: `Recursion guard blocked '${nodeSignature}': remaining budget $${ctx.remainingBudgetUsd.toFixed(6)} exhausted (BUDGET_EXHAUSTED).`,
      };
    }
  }

  return {
    allowed: true,
    reason: 'ALLOWED',
    context: ctx,
  };
}

/**
 * Produces an immutable child ExecutionGuardContext for the next hop.
 */
export function advanceGuardContext(
  rawContext: Partial<ExecutionGuardContext> | null | undefined,
  nodeSignature: string,
  options?: AdvanceGuardOptions,
): ExecutionGuardContext {
  const mode = options?.mode ?? 'event';
  const ctx = createGuardContext(rawContext, { mode });

  const visited = [...ctx.visitedNodes];
  if (!visited.includes(nodeSignature)) {
    visited.push(nodeSignature);
  }
  if (options?.additionalNodes) {
    for (const extra of options.additionalNodes) {
      if (extra && !visited.includes(extra)) {
        visited.push(extra);
      }
    }
  }

  const next: ExecutionGuardContext = {
    correlationId: ctx.correlationId,
    causationId: options?.causationId ?? ctx.causationId,
    depth: ctx.depth + 1,
    maxDepth: ctx.maxDepth,
    visitedNodes: visited,
  };

  if (ctx.remainingBudgetUsd !== undefined) {
    const deducted = options?.costDeductedUsd ?? 0;
    next.remainingBudgetUsd = Math.max(0, Number((ctx.remainingBudgetUsd - deducted).toFixed(8)));
  }

  return next;
}

/**
 * Deducts spend from an ExecutionGuardContext without incrementing depth.
 */
export function deductBudget(
  ctx: ExecutionGuardContext,
  costUsd: number,
): ExecutionGuardContext {
  if (ctx.remainingBudgetUsd === undefined) {
    return { ...ctx, visitedNodes: [...ctx.visitedNodes] };
  }
  return {
    ...ctx,
    visitedNodes: [...ctx.visitedNodes],
    remainingBudgetUsd: Math.max(0, Number((ctx.remainingBudgetUsd - Math.max(0, costUsd)).toFixed(8))),
  };
}

/**
 * Canonical JSON serialization with recursively sorted object keys
 * so parameter hashing is deterministic across TypeScript and Python.
 */
export function canonicalizeValue(value: unknown): string {
  if (value === null || value === undefined) {
    return 'null';
  }
  if (typeof value === 'boolean' || typeof value === 'number') {
    return JSON.stringify(value);
  }
  if (typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map((item) => canonicalizeValue(item)).join(',') + ']';
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    const entries = keys
      .filter((k) => obj[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonicalizeValue(obj[k])}`);
    return '{' + entries.join(',') + '}';
  }
  return JSON.stringify(String(value));
}

/**
 * Pure-JS SHA-256 fallback so canonicalJsonHash produces identical hex digests
 * in both Node.js and browser environments without external dependencies.
 */
function sha256Hex(message: string): string {
  // Encode UTF-8 string to bytes
  const bytes: number[] = [];
  for (let i = 0; i < message.length; i++) {
    let code = message.charCodeAt(i);
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0xd800 || code >= 0xe000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      i++;
      code = 0x10000 + (((code & 0x3ff) << 10) | (message.charCodeAt(i) & 0x3ff));
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }

  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const bitLen = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) {
    bytes.push(0);
  }
  const hiBitLen = Math.floor(bitLen / 0x100000000);
  const loBitLen = bitLen >>> 0;
  bytes.push(
    (hiBitLen >>> 24) & 0xff,
    (hiBitLen >>> 16) & 0xff,
    (hiBitLen >>> 8) & 0xff,
    hiBitLen & 0xff,
    (loBitLen >>> 24) & 0xff,
    (loBitLen >>> 16) & 0xff,
    (loBitLen >>> 8) & 0xff,
    loBitLen & 0xff,
  );

  const w = new Int32Array(64);
  for (let offset = 0; offset < bytes.length; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] =
        (bytes[offset + i * 4] << 24) |
        (bytes[offset + i * 4 + 1] << 16) |
        (bytes[offset + i * 4 + 2] << 8) |
        bytes[offset + i * 4 + 3];
    }
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i] + w[i]) | 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) | 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) | 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) | 0;
    }

    h0 = (h0 + a) | 0;
    h1 = (h1 + b) | 0;
    h2 = (h2 + c) | 0;
    h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0;
    h5 = (h5 + f) | 0;
    h6 = (h6 + g) | 0;
    h7 = (h7 + h) | 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => (n >>> 0).toString(16).padStart(8, '0'))
    .join('');
}

export function canonicalJsonHash(value: unknown): string {
  return sha256Hex(canonicalizeValue(value));
}

export interface ToolLoopCheckResult {
  tripped: boolean;
  count: number;
  signature: string;
  auditEvent?: GuardAuditEvent;
}

/**
 * In-process circuit breaker that trips when the same (toolName, parametersHash)
 * repeats `threshold` times (default: 3).
 */
export class ToolLoopCircuitBreaker {
  private readonly threshold: number;
  private readonly counts: Map<string, number> = new Map();

  constructor(threshold: number = DEFAULT_TOOL_LOOP_THRESHOLD) {
    this.threshold = Math.max(1, Math.floor(threshold));
  }

  recordAndCheck(
    toolName: string,
    parameters: unknown,
    guardContext: ExecutionGuardContext,
  ): ToolLoopCheckResult {
    const paramsHash = canonicalJsonHash(parameters ?? {}).slice(0, 16);
    const signature = `tool:${toolName}:${paramsHash}`;
    const count = (this.counts.get(signature) ?? 0) + 1;
    this.counts.set(signature, count);

    if (count >= this.threshold) {
      const auditEvent: GuardAuditEvent = {
        eventType: 'CIRCUIT_OPEN',
        reason: 'CIRCUIT_OPEN',
        correlationId: guardContext.correlationId,
        causationId: guardContext.causationId,
        depth: guardContext.depth,
        maxDepth: guardContext.maxDepth,
        nodeSignature: signature,
        remainingBudgetUsd: guardContext.remainingBudgetUsd,
        timestamp: new Date().toISOString(),
      };
      return { tripped: true, count, signature, auditEvent };
    }

    return { tripped: false, count, signature };
  }

  reset(): void {
    this.counts.clear();
  }
}
