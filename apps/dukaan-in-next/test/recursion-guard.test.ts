import assert from 'assert';
import { AgentWorker } from '../src/ai/agentWorker';
import { Orchestrator } from '../src/ai/orchestrator';
import { AgentSupervisor } from '../src/ai/supervisor';
import { toolRegistry } from '../src/ai/toolRegistry';
import { eventBus } from '../src/lib/services/domain-event-bus';

async function runDukaanInNextGuardTests() {
  console.log('Running dukaan-in-next AgentWorker, Orchestrator, Supervisor & DomainEventBus guard tests...');

  // Register a deterministic test tool
  let toolExecutions = 0;
  toolRegistry.register({
    name: 'check_khata_balance',
    description: 'Checks customer khata balance',
    inputSchema: { type: 'object', properties: { customerId: { type: 'string' } } },
    exampleInput: { customerId: 'cust-1' },
    exampleOutput: { balance: 500 },
    handler: async () => {
      toolExecutions++;
      return { balance: 500 };
    },
  });

  // 1. Tool-loop circuit breaker trips on 3rd identical (toolName, parametersHash) call
  {
    toolExecutions = 0;
    const worker = new AgentWorker({
      agentId: 'worker-loop-test',
      maxIterations: 10,
      costCapUsd: 1.0,
      toolLoopThreshold: 3,
    });

    // Mock LLM to always plan and call the exact same tool + parameters
    let llmCalls = 0;
    (worker as any).invokeLLMWithRetry = async (_ctx: string[], mode: 'thought' | 'action') => {
      llmCalls++;
      if (mode === 'thought') {
        return { data: { reasoning: 'Check balance again', plan: ['check_khata_balance'] }, cost: 0.0001 };
      }
      return {
        data: { toolName: 'check_khata_balance', parameters: { customerId: 'cust-1', store: 's1' } },
        cost: 0.0001,
      };
    };

    const output = await worker.run('Check balance for cust-1');
    assert(output.includes('CIRCUIT_OPEN'), `Expected CIRCUIT_OPEN escalation, got: ${output}`);
    assert.strictEqual(toolExecutions, 2, 'Tool should execute twice and be blocked on 3rd identical call');
    assert(llmCalls < 10, 'Circuit breaker must stop before consuming maxIterations');
    console.log('  ✓ AgentWorker.run trips CIRCUIT_OPEN on 3rd identical tool call');
  }

  // 2. AgentWorker enforces inherited remainingBudgetUsd and depth limits
  {
    const worker = new AgentWorker({
      agentId: 'worker-budget-test',
      maxIterations: 10,
      costCapUsd: 0.5,
    });
    (worker as any).invokeLLMWithRetry = async (_ctx: string[], mode: 'thought' | 'action') => {
      if (mode === 'thought') {
        return { data: { reasoning: 'Step', plan: ['check_khata_balance'] }, cost: 0.003 };
      }
      return { data: { toolName: 'check_khata_balance', parameters: { customerId: `c-${Math.random()}` } }, cost: 0.003 };
    };

    const budgetResp = await worker.run('Do expensive work', {
      correlationId: 'corr-budget-parent',
      depth: 1,
      maxDepth: 3,
      visitedNodes: ['agent:parent'],
      remainingBudgetUsd: 0.002,
    });
    assert(
      budgetResp.includes('BUDGET_EXHAUSTED'),
      `Expected BUDGET_EXHAUSTED response, got: ${budgetResp}`,
    );
    assert.strictEqual(worker.getGuardContext().remainingBudgetUsd, 0);

    // Depth exceeded
    const depthResp = await worker.run('Too deep', {
      correlationId: 'corr-depth-parent',
      depth: 3,
      maxDepth: 3,
      visitedNodes: ['agent:a', 'agent:b', 'agent:c'],
      remainingBudgetUsd: 1.0,
    });
    assert(
      depthResp.includes('MAX_DEPTH_EXCEEDED'),
      `Expected MAX_DEPTH_EXCEEDED response, got: ${depthResp}`,
    );
    console.log('  ✓ AgentWorker enforces inherited remainingBudgetUsd and depth limits');
  }

  // 3. Orchestrator.execute enforces parent guardContext depth & budget
  {
    const res = await Orchestrator.execute(
      {
        query: 'Complex reconciliation question',
        shopContext: {
          shop_id: 'shop-1',
          name: 'Sharma Kirana',
          region: 'IN',
          paymentModes: ['CASH', 'UPI'],
          timings: '9-9',
          known_products_and_prices: '',
          rules: { credit_limit_per_transaction: 5000, allow_credit: true },
        },
        guardContext: {
          correlationId: 'corr-orch-1',
          depth: 3,
          maxDepth: 3,
          visitedNodes: ['agent:root'],
          remainingBudgetUsd: 0.05,
        },
      },
    );
    assert.strictEqual(res.escalate, true);
    assert(res.response?.includes('MAX_DEPTH_EXCEEDED'), `Expected MAX_DEPTH_EXCEEDED, got: ${res.response}`);
    console.log('  ✓ Orchestrator.execute enforces parent guardContext depth limit');
  }

  // 4. AgentSupervisor.handle enforces parent guardContext depth & budget
  {
    const supervisor = new AgentSupervisor();
    const resDepth = await supervisor.handle('Nested supervisor call', {
      correlationId: 'corr-sup-1',
      depth: 3,
      maxDepth: 3,
      visitedNodes: ['agent:root'],
      remainingBudgetUsd: 0.05,
    });
    assert(resDepth.includes('MAX_DEPTH_EXCEEDED'), `Expected MAX_DEPTH_EXCEEDED, got: ${resDepth}`);

    const resBudget = await supervisor.handle('Zero budget call', {
      correlationId: 'corr-sup-2',
      depth: 0,
      maxDepth: 3,
      visitedNodes: [],
      remainingBudgetUsd: 0,
    });
    assert(resBudget.includes('BUDGET_EXHAUSTED'), `Expected BUDGET_EXHAUSTED, got: ${resBudget}`);
    console.log('  ✓ AgentSupervisor.handle enforces parent depth and budget limits');
  }

  // 5. DomainEventBus.emit enforces re-entrant cycle detection and maxDepth
  {
    eventBus.clearListeners();
    let countA = 0;
    let countB = 0;

    eventBus.on('ledger.entry.created', () => {
      countA++;
      eventBus.emit('shop.status.updated', 'ledger_module', { step: 'B' });
    });
    eventBus.on('shop.status.updated', () => {
      countB++;
      // Re-entrant cycle A -> B -> A
      eventBus.emit('ledger.entry.created', 'ledger_module', { step: 'A_again' });
    });

    eventBus.emit('ledger.entry.created', 'ledger_module', { step: 'A' });
    assert.strictEqual(countA, 1, 'Cycle A -> B -> A must only invoke A once');
    assert.strictEqual(countB, 1, 'Cycle A -> B -> A must only invoke B once');

    // Explicit maxDepth check
    const depthDecision = eventBus.emit(
      'customer.created',
      'crm',
      { id: 'c1' },
      'corr-dom-depth',
      { correlationId: 'corr-dom-depth', depth: 5, maxDepth: 5, visitedNodes: [] },
    );
    assert.strictEqual(depthDecision.allowed, false);
    assert.strictEqual(depthDecision.reason, 'MAX_DEPTH_EXCEEDED');
    eventBus.clearListeners();
    console.log('  ✓ DomainEventBus.emit intercepts re-entrant cycles and MAX_DEPTH_EXCEEDED');
  }

  console.log('\n🎉 ALL DUKAAN-IN-NEXT RECURSION GUARD TESTS PASSED!\n');
}

runDukaanInNextGuardTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
