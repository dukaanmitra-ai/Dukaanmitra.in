import assert from 'node:assert/strict';
import {
  CANONICAL_ROLES,
  ACCOUNT_STATUSES,
  ROLE_PERMISSIONS,
  LEGACY_ROLE_MAP,
  MAX_CUSTOM_CLAIMS_BYTES,
  isCanonicalRole,
  isAccountStatus,
  normalizeRole,
  isInternalRole,
  hasPermission,
  hasAnyRole,
  toPrismaUserRole,
  fromPrismaUserRole,
  buildCustomClaims,
} from '../src/index';

console.log('🧪 Running @dukaanmitra/rbac unit tests...');

// 1. Exact five canonical roles
assert.deepEqual([...CANONICAL_ROLES], [
  'super_admin',
  'sales_rep',
  'delivery_lead',
  'finance',
  'client',
]);
assert.deepEqual([...ACCOUNT_STATUSES], ['active', 'pending', 'suspended']);

// 2. Role validation & fail-closed normalization
for (const role of CANONICAL_ROLES) {
  assert.equal(isCanonicalRole(role), true);
  assert.equal(normalizeRole(role), role);
}
assert.equal(isCanonicalRole('owner'), false);
assert.equal(isCanonicalRole('merchant'), false);
assert.equal(isCanonicalRole('superadmin'), false);
assert.equal(normalizeRole('owner'), null, 'Legacy role must fail closed by default');
assert.equal(normalizeRole('superadmin'), null, 'Legacy role must fail closed by default');
assert.equal(normalizeRole('unknown_role', { allowLegacy: true }), null, 'Unknown role must fail closed');
assert.equal(normalizeRole(null, { allowLegacy: true }), null);

// 3. Deterministic legacy migration map
assert.equal(LEGACY_ROLE_MAP.owner, 'client');
assert.equal(LEGACY_ROLE_MAP.merchant, 'client');
assert.equal(LEGACY_ROLE_MAP.superadmin, 'super_admin');
assert.equal(normalizeRole('owner', { allowLegacy: true }), 'client');
assert.equal(normalizeRole('merchant', { allowLegacy: true }), 'client');
assert.equal(normalizeRole('superadmin', { allowLegacy: true }), 'super_admin');
assert.equal(normalizeRole('franchise_admin', { allowLegacy: true }), 'sales_rep');

// 4. Internal vs external roles
assert.equal(isInternalRole('super_admin'), true);
assert.equal(isInternalRole('sales_rep'), true);
assert.equal(isInternalRole('delivery_lead'), true);
assert.equal(isInternalRole('finance'), true);
assert.equal(isInternalRole('client'), false);

// 5. Permission matrix checks across all five tiers
assert.equal(hasPermission('super_admin', 'users:manage_roles'), true);
assert.equal(hasPermission('super_admin', 'admin_console:access'), true);
assert.equal(hasPermission('sales_rep', 'shops:create'), true);
assert.equal(hasPermission('sales_rep', 'seo_dashboard:access'), true);
assert.equal(hasPermission('sales_rep', 'users:manage_roles'), false);
assert.equal(hasPermission('delivery_lead', 'orders:manage_fulfillment'), true);
assert.equal(hasPermission('delivery_lead', 'finance:reconcile'), false);
assert.equal(hasPermission('finance', 'finance:reconcile'), true);
assert.equal(hasPermission('finance', 'ledger:read'), true);
assert.equal(hasPermission('finance', 'ledger:write'), false);
assert.equal(hasPermission('client', 'shops:read_own'), true);
assert.equal(hasPermission('client', 'inventory:write'), true);
assert.equal(hasPermission('client', 'shops:read_all'), false);
assert.equal(hasPermission('client', 'admin_console:access'), false);
assert.equal(hasPermission(null, 'shops:read_own'), false);

// 6. hasAnyRole & Prisma enum conversion
assert.equal(hasAnyRole('finance', ['super_admin', 'finance']), true);
assert.equal(hasAnyRole('client', ['super_admin', 'finance']), false);
for (const role of CANONICAL_ROLES) {
  assert.equal(fromPrismaUserRole(toPrismaUserRole(role)), role);
  assert.ok(ROLE_PERMISSIONS[role].length > 0);
}

// 7. Compact Firebase custom claims (< 1000 bytes)
const claims = buildCustomClaims({ role: 'client', status: 'active', shopId: 'shop-a' });
assert.deepEqual(claims, { role: 'client', status: 'active', shopId: 'shop-a' });
assert.ok(Buffer.byteLength(JSON.stringify(claims), 'utf8') < MAX_CUSTOM_CLAIMS_BYTES);
assert.equal(isAccountStatus('suspended'), true);
assert.throws(() =>
  buildCustomClaims({ role: 'client', status: 'active', shopId: 'x'.repeat(1000) })
);

console.log('✅ All @dukaanmitra/rbac tests passed!');
