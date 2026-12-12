import assert from 'assert';
import {
  CANONICAL_ROLES,
  RBAC_POLICY,
  isCanonicalRole,
  isBlockedSystemActor,
  normalizeLegacyRole,
  hasPermission,
  canAccessRoute,
  isRoleDowngrade,
  canApproveProposal,
  getAllowedProposalApprovers,
} from '../src/index';

// 1. Canonical five-tier enum validation
assert.deepStrictEqual([...CANONICAL_ROLES], [
  'super_admin',
  'sales_rep',
  'delivery_lead',
  'finance',
  'client',
]);
assert.deepStrictEqual(RBAC_POLICY.roles, [...CANONICAL_ROLES]);

// 2. Deny-by-default for unknown/missing roles
assert.strictEqual(isCanonicalRole('super_admin'), true);
assert.strictEqual(isCanonicalRole('owner'), false);
assert.strictEqual(isCanonicalRole('operator'), false);
assert.strictEqual(isCanonicalRole(undefined), false);
assert.strictEqual(hasPermission('unknown_role', 'api:sales'), false);
assert.strictEqual(canAccessRoute('unknown_role', 'POST /sales'), false);

// 3. Route permission matrix checks
assert.strictEqual(canAccessRoute('sales_rep', 'POST /onboard'), true);
assert.strictEqual(canAccessRoute('super_admin', 'POST /onboard'), true);
assert.strictEqual(canAccessRoute('delivery_lead', 'POST /onboard'), false);
assert.strictEqual(canAccessRoute('finance', 'POST /onboard'), false);
assert.strictEqual(canAccessRoute('client', 'POST /onboard'), false);

assert.strictEqual(canAccessRoute('delivery_lead', 'POST /inventory/intent'), true);
assert.strictEqual(canAccessRoute('client', 'POST /inventory/intent'), true);
assert.strictEqual(canAccessRoute('sales_rep', 'POST /inventory/intent'), false);
assert.strictEqual(canAccessRoute('finance', 'POST /inventory/intent'), false);

assert.strictEqual(canAccessRoute('finance', 'POST /sales'), true);
assert.strictEqual(canAccessRoute('sales_rep', 'POST /sales'), true);
assert.strictEqual(canAccessRoute('delivery_lead', 'POST /sales'), false);

// 4. Maker-checker proposal approval policy
assert.deepStrictEqual(getAllowedProposalApprovers('ledger.debit', 500), ['super_admin', 'finance']);
assert.deepStrictEqual(getAllowedProposalApprovers('ledger.debit', 10000), ['super_admin']);
assert.deepStrictEqual(getAllowedProposalApprovers('payout.execute', 100), ['super_admin']);

assert.strictEqual(canApproveProposal('finance', 'ledger.debit', 500), true);
assert.strictEqual(canApproveProposal('finance', 'ledger.debit', 5000), false);
assert.strictEqual(canApproveProposal('super_admin', 'ledger.debit', 5000), true);
assert.strictEqual(canApproveProposal('sales_rep', 'ledger.debit', 500), false);
assert.strictEqual(canApproveProposal('delivery_lead', 'ledger.debit', 500), false);
assert.strictEqual(canApproveProposal('client', 'ledger.debit', 500), false);

for (const blocked of ['bot', 'ai', 'system', 'n8n', 'ai_agent']) {
  assert.strictEqual(isBlockedSystemActor(blocked), true);
  assert.strictEqual(canApproveProposal(blocked, 'ledger.debit', 100), false);
}

// 5. Role downgrade detection
assert.strictEqual(isRoleDowngrade('super_admin', 'finance'), true);
assert.strictEqual(isRoleDowngrade('finance', 'client'), true);
assert.strictEqual(isRoleDowngrade('client', 'sales_rep'), false);
assert.strictEqual(isRoleDowngrade('sales_rep', 'sales_rep'), false);

// 6. Legacy normalization adapter
assert.strictEqual(normalizeLegacyRole('salesman'), 'sales_rep');
assert.strictEqual(normalizeLegacyRole('accountant'), 'finance');
assert.strictEqual(normalizeLegacyRole('owner'), 'client');
assert.strictEqual(normalizeLegacyRole('customer'), 'client');
assert.strictEqual(normalizeLegacyRole('not_a_real_role'), null);

console.log('✅ All @dukaanmitra/rbac-contract tests passed!');
