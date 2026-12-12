import assert from 'assert';
import fs from 'fs';
import path from 'path';
import {
  DEFAULT_AGENT_MAX_DEPTH,
  DEFAULT_EVENT_MAX_DEPTH,
  HARD_MAX_DEPTH_CEILING,
  ToolLoopCircuitBreaker,
  advanceGuardContext,
  canonicalJsonHash,
  createGuardContext,
  deductBudget,
  evaluateGuard,
} from '../src/index';
import { BaseEnterpriseAgent, globalAgentSwarm } from '../../enterprise-agents/index';

const vectorsPath = path.resolve(__dirname, '../test-vectors/guard-vectors.json');
const vectors = JSON.parse(fs.readFileSync(vectorsPath, 'utf-8'));

async function runTests() {
  console.log('Running @dukaanmitra/workflow-guard shared vector parity & unit tests...');

  // 1. Evaluate cases from shared JSON test vectors
  for (const tc of vectors.evaluateCases) {
    const decision = evaluateGuard(tc.context, tc.nodeSignature, {
      mode: tc.mode,
      estimatedCostUsd: tc.estimatedCostUsd,
    });
    assert.strictEqual(
      decision.allowed,
      tc.expected.allowed,
      `[${tc.name}] allowed mismatch`,
    );
    assert.strictEqual(
      decision.reason,
      tc.expected.reason,
      `[${tc.name}] reason mismatch`,
    );
    assert.strictEqual(
      decision.context.depth,
      tc.expected.depth,
      `[${tc.name}] depth mismatch`,
    );
    assert.strictEqual(
      decision.context.maxDepth,
      tc.expected.maxDepth,
      `[${tc.name}] maxDepth mismatch`,
    );
    assert(decision.context.correlationId.length > 0, `[${tc.name}] correlationId missing`);
    if (!tc.expected.allowed) {
      assert(decision.auditEvent, `[${tc.name}] auditEvent must be present on block`);
      assert.strictEqual(decision.auditEvent.nodeSignature, tc.nodeSignature);
      assert.strictEqual(decision.auditEvent.correlationId, decision.context.correlationId);
    }
  }
  console.log(`  ✓ Passed all ${vectors.evaluateCases.length} evaluateCases`);

  // 2. Canonical hash parity cases
  for (const tc of vectors.hashParityCases) {
    const hashA = canonicalJsonHash(tc.a);
    const hashB = canonicalJsonHash(tc.b);
    assert.strictEqual(hashA.length, 64, `[${tc.name}] sha256 hex must be 64 chars`);
    assert.strictEqual(
      hashA === hashB,
      tc.expectedEqual,
      `[${tc.name}] hash equality mismatch`,
    );
  }
  console.log(`  ✓ Passed all ${vectors.hashParityCases.length} hashParityCases`);

  // 3. Tool-loop circuit breaker cases
  for (const tc of vectors.toolLoopCases) {
    const breaker = new ToolLoopCircuitBreaker(tc.threshold);
    const ctx = createGuardContext({ correlationId: 'corr-tool-loop' }, { mode: 'agent' });
    for (const call of tc.calls) {
      const res = breaker.recordAndCheck(call.toolName, call.parameters, ctx);
      assert.strictEqual(res.tripped, call.expectedTripped, `[${tc.name}] tripped mismatch`);
      assert.strictEqual(res.count, call.expectedCount, `[${tc.name}] count mismatch`);
      if (call.expectedTripped) {
        assert(res.auditEvent, `[${tc.name}] auditEvent must be emitted on trip`);
        assert.strictEqual(res.auditEvent.eventType, 'CIRCUIT_OPEN');
      }
    }
  }
  console.log(`  ✓ Passed all ${vectors.toolLoopCases.length} toolLoopCases`);

  // 4. Advance & budget deduction immutability
  assert.strictEqual(DEFAULT_EVENT_MAX_DEPTH, 5);
  assert.strictEqual(DEFAULT_AGENT_MAX_DEPTH, 3);
  assert.strictEqual(HARD_MAX_DEPTH_CEILING, 10);

  const root = createGuardContext({ remainingBudgetUsd: 0.05 }, { mode: 'agent' });
  const child = advanceGuardContext(root, 'agent:root', {
    causationId: 'evt-1',
    costDeductedUsd: 0.02,
    mode: 'agent',
  });
  assert.strictEqual(root.depth, 0);
  assert.strictEqual(child.depth, 1);
  assert.strictEqual(child.correlationId, root.correlationId);
  assert.strictEqual(child.causationId, 'evt-1');
  assert.deepStrictEqual(child.visitedNodes, ['agent:root']);
  assert.strictEqual(child.remainingBudgetUsd, 0.03);

  const deducted = deductBudget(child, 0.03);
  assert.strictEqual(deducted.remainingBudgetUsd, 0);
  const budgetBlocked = evaluateGuard(deducted, 'agent:next', { mode: 'agent' });
  assert.strictEqual(budgetBlocked.allowed, false);
  assert.strictEqual(budgetBlocked.reason, 'BUDGET_EXHAUSTED');
  console.log('  ✓ Passed immutability, advanceGuardContext, and deductBudget checks');

  // 5. BaseEnterpriseAgent.executeTask depth & cycle checks
  const res1 = await globalAgentSwarm.dispatch('finance', {
    type: 'RECONCILE_KHATA',
    payload: { entryId: 'k1' },
    tenantId: 'tenant-1',
  });
  assert.strictEqual(res1.status, 'COMPLETED');
  assert(res1.guardContext && res1.guardContext.depth === 1);

  // Cycle: re-executing same agent + task with returned guardContext
  const resCycle = await globalAgentSwarm.dispatch('finance', {
    type: 'RECONCILE_KHATA',
    payload: { entryId: 'k1' },
    tenantId: 'tenant-1',
    guardContext: res1.guardContext,
  });
  assert.strictEqual(resCycle.status, 'REJECTED');
  assert.strictEqual(resCycle.guardReason, 'CYCLE_DETECTED');

  // Max depth exceeded
  const customAgent = new BaseEnterpriseAgent({
    id: 'agent_test',
    name: 'Test Agent',
    role: 'Test',
    category: 'Test',
    permissions: ['READ'],
    maxSpendingLimit: 0,
  });
  const resDepth = await customAgent.executeTask({
    type: 'RUN_CHECK',
    payload: {},
    tenantId: 'tenant-1',
    guardContext: {
      correlationId: 'corr-ent-1',
      depth: 3,
      maxDepth: 3,
      visitedNodes: [],
    },
  });
  assert.strictEqual(resDepth.status, 'REJECTED');
  assert.strictEqual(resDepth.guardReason, 'MAX_DEPTH_EXCEEDED');
  console.log('  ✓ Passed BaseEnterpriseAgent depth and cycle guard tests');

  console.log('\n🎉 ALL WORKFLOW-GUARD & ENTERPRISE-AGENTS TESTS PASSED!\n');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
