import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ROLES,
  PERMISSION_MATRIX,
  LEGACY_ROLE_MAP,
  PROTECTED_USER_FIELDS,
  isValidRole,
  normalizeRole,
  hasPermission,
  canAccessTenant,
  extractClaims,
  evaluateAuthorization,
} from '../lib/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const permissionsJson = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../permissions.json'), 'utf8')
);

test('ESM exports match canonical permissions.json exactly', () => {
  assert.deepEqual([...ROLES], permissionsJson.roles);
  assert.deepEqual(PERMISSION_MATRIX, permissionsJson.matrix);
  assert.deepEqual(LEGACY_ROLE_MAP, permissionsJson.legacyRoleMap);
  assert.deepEqual([...PROTECTED_USER_FIELDS], permissionsJson.protectedUserFields);
});

test('5-tier role validation and legacy normalization', () => {
  for (const role of ['super_admin', 'sales_rep', 'delivery_lead', 'finance', 'client']) {
    assert.equal(isValidRole(role), true);
    assert.equal(normalizeRole(role), role);
  }
  assert.equal(isValidRole('owner'), false);
  assert.equal(normalizeRole('owner'), 'client');
  assert.equal(normalizeRole('merchant'), 'client');
  assert.equal(normalizeRole('staff'), 'sales_rep');
  assert.equal(normalizeRole('franchise_admin'), 'sales_rep');
  assert.equal(normalizeRole('superadmin'), 'super_admin');
  assert.equal(normalizeRole('bot'), null);
});

test('5-tier permission boundaries and tenant isolation', () => {
  assert.equal(hasPermission('super_admin', 'admin:dashboard'), true);
  assert.equal(hasPermission('finance', 'finance:write'), true);
  assert.equal(hasPermission('finance', 'admin:dashboard'), false);
  assert.equal(hasPermission('sales_rep', 'orders:write'), true);
  assert.equal(hasPermission('sales_rep', 'finance:write'), false);
  assert.equal(hasPermission('delivery_lead', 'delivery:write'), true);
  assert.equal(hasPermission('delivery_lead', 'ledger:create'), false);
  assert.equal(hasPermission('client', 'khata:read'), true);
  assert.equal(hasPermission('client', 'users:manage'), false);

  const superAdmin = extractClaims({ uid: 'u1', role: 'super_admin', status: 'active' });
  const clientA = extractClaims({ uid: 'u2', role: 'client', shop_id: 'shop_A', status: 'active' });
  const suspended = extractClaims({ uid: 'u3', role: 'finance', shop_id: 'shop_A', status: 'suspended' });

  assert.equal(canAccessTenant(superAdmin, 'shop_B'), true);
  assert.equal(canAccessTenant(clientA, 'shop_A'), true);
  assert.equal(canAccessTenant(clientA, 'shop_B'), false);
  assert.equal(canAccessTenant(suspended, 'shop_A'), false);

  assert.equal(evaluateAuthorization(null).statusCode, 401);
  assert.equal(evaluateAuthorization(suspended, { shopId: 'shop_A' }).statusCode, 403);
  assert.equal(evaluateAuthorization(clientA, { permission: 'admin:dashboard' }).statusCode, 403);
  assert.equal(evaluateAuthorization(clientA, { shopId: 'shop_B' }).statusCode, 403);
  assert.equal(evaluateAuthorization(clientA, { permission: 'khata:read', shopId: 'shop_A' }).allowed, true);
});
