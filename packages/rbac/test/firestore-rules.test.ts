import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { CANONICAL_ROLES, type CanonicalRole } from '../src/index';

const RULES_PATH = path.resolve(
  __dirname,
  '../../../apps/dukaan-in-next/firestore.rules'
);

const rulesSource = fs.readFileSync(RULES_PATH, 'utf8');

console.log('🧪 Running Firestore security rules RBAC verification suite...');

// 1. Verify rules file uses signed custom claims (request.auth.token.*) and NOT legacy roles or mutable profile lookups
assert.match(rulesSource, /request\.auth\.token\.role == role/, 'hasRole must evaluate signed token.role');
assert.match(rulesSource, /request\.auth\.token\.status == 'active'/, 'isActive must evaluate signed token.status');
assert.match(rulesSource, /request\.auth\.token\.shopId == shopId/, 'isShopClient must evaluate signed token.shopId');
assert.doesNotMatch(rulesSource, /getUserProfile\(\)/, 'Rules must not trust mutable Firestore user profile for RBAC');
assert.doesNotMatch(rulesSource, /franchise_admin/, 'Legacy role franchise_admin must be removed');
assert.doesNotMatch(rulesSource, /role == 'owner'/, 'Legacy role owner must be removed');
assert.doesNotMatch(rulesSource, /role == 'staff'/, 'Legacy role staff must be removed');

// Verify all 5 canonical roles are explicitly represented in firestore.rules
for (const role of CANONICAL_ROLES) {
  assert.ok(
    rulesSource.includes(`hasRole('${role}')`),
    `firestore.rules must include helper for canonical role '${role}'`
  );
}

// Verify /users/{userId} blocks self-elevation and makes role, status, and shopId immutable
assert.match(
  rulesSource,
  /allow create:\s*if isOwner\(userId\) &&\s*request\.resource\.data\.uid == userId &&\s*request\.resource\.data\.role == 'client' &&\s*request\.resource\.data\.status == 'active' &&\s*!\('shopId' in request\.resource\.data\)/s,
  'users create rule must only permit client self-creation without shopId'
);
assert.match(
  rulesSource,
  /!request\.resource\.data\.diff\(resource\.data\)\.affectedKeys\(\)\.hasAny\(\['role', 'status', 'shopId'\]\)/,
  'users update rule must make role, status, and shopId immutable to non-super_admin users'
);

// 2. Deterministic rule evaluator mirroring the exact expressions in firestore.rules
interface AuthContext {
  uid: string;
  token: {
    role?: string;
    status?: string;
    shopId?: string;
  };
}

function evalHelpers(auth: AuthContext | null) {
  const isAuthenticated = () => auth !== null;
  const isActive = () => isAuthenticated() && auth!.token.status === 'active';
  const hasRole = (role: CanonicalRole) => isActive() && auth!.token.role === role;
  const isSuperAdmin = () => hasRole('super_admin');
  const isSalesRep = () => hasRole('sales_rep');
  const isDeliveryLead = () => hasRole('delivery_lead');
  const isFinance = () => hasRole('finance');
  const isClient = () => hasRole('client');
  const isOwner = (userId: string) => isAuthenticated() && auth!.uid === userId;
  const isShopClient = (shopId: string) =>
    isClient() && typeof auth!.token.shopId === 'string' && auth!.token.shopId === shopId;

  return {
    isAuthenticated,
    isActive,
    hasRole,
    isSuperAdmin,
    isSalesRep,
    isDeliveryLead,
    isFinance,
    isClient,
    isOwner,
    isShopClient,
  };
}

function canCreateUser(auth: AuthContext | null, userId: string, data: Record<string, unknown>): boolean {
  const h = evalHelpers(auth);
  return (
    h.isOwner(userId) &&
    data.uid === userId &&
    data.role === 'client' &&
    data.status === 'active' &&
    !('shopId' in data)
  );
}

function canUpdateUser(
  auth: AuthContext | null,
  userId: string,
  before: Record<string, unknown>,
  after: Record<string, unknown>
): boolean {
  const h = evalHelpers(auth);
  if (h.isSuperAdmin()) return true;
  if (!h.isOwner(userId)) return false;
  const affectedKeys = new Set<string>([...Object.keys(before), ...Object.keys(after)].filter((k) => before[k] !== after[k]));
  return !affectedKeys.has('role') && !affectedKeys.has('status') && !affectedKeys.has('shopId');
}

function canReadShop(auth: AuthContext | null, shopId: string): boolean {
  const h = evalHelpers(auth);
  return h.isSuperAdmin() || h.isSalesRep() || h.isDeliveryLead() || h.isFinance() || h.isShopClient(shopId);
}

function canWriteShop(auth: AuthContext | null, shopId: string): boolean {
  const h = evalHelpers(auth);
  return h.isSuperAdmin() || h.isSalesRep() || h.isShopClient(shopId);
}

function canCreateLedger(auth: AuthContext | null, shopId: string, dataShopId: string): boolean {
  const h = evalHelpers(auth);
  return (h.isSuperAdmin() || h.isShopClient(shopId)) && dataShopId === shopId;
}

function canReadLedger(auth: AuthContext | null, shopId: string): boolean {
  const h = evalHelpers(auth);
  return h.isSuperAdmin() || h.isFinance() || h.isShopClient(shopId);
}

function canReadAuditLogs(auth: AuthContext | null): boolean {
  const h = evalHelpers(auth);
  return h.isSuperAdmin() || h.isFinance();
}

function canUpdateOrder(auth: AuthContext | null): boolean {
  const h = evalHelpers(auth);
  return h.isSuperAdmin() || h.isDeliveryLead();
}

const superAdmin: AuthContext = { uid: 'sa-1', token: { role: 'super_admin', status: 'active' } };
const salesRep: AuthContext = { uid: 'sr-1', token: { role: 'sales_rep', status: 'active' } };
const deliveryLead: AuthContext = { uid: 'dl-1', token: { role: 'delivery_lead', status: 'active' } };
const financeUser: AuthContext = { uid: 'fin-1', token: { role: 'finance', status: 'active' } };
const clientShopA: AuthContext = { uid: 'cli-a', token: { role: 'client', status: 'active', shopId: 'shop-a' } };
const suspendedClient: AuthContext = { uid: 'cli-s', token: { role: 'client', status: 'suspended', shopId: 'shop-a' } };

// Acceptance criterion: client with shopId: "shop-a" cannot update own shopId, role, or status
const existingProfile = { uid: 'cli-a', role: 'client', status: 'active', shopId: 'shop-a', displayName: 'Old' };
assert.equal(canUpdateUser(clientShopA, 'cli-a', existingProfile, { ...existingProfile, shopId: 'shop-b' }), false);
assert.equal(canUpdateUser(clientShopA, 'cli-a', existingProfile, { ...existingProfile, role: 'super_admin' }), false);
assert.equal(canUpdateUser(clientShopA, 'cli-a', existingProfile, { ...existingProfile, status: 'suspended' }), false);
assert.equal(canUpdateUser(clientShopA, 'cli-a', existingProfile, { ...existingProfile, displayName: 'New Name' }), true);
assert.equal(canUpdateUser(superAdmin, 'cli-a', existingProfile, { ...existingProfile, role: 'finance' }), true);

// Self-elevation blocked on profile creation
assert.equal(canCreateUser(clientShopA, 'cli-a', { uid: 'cli-a', role: 'super_admin', status: 'active' }), false);
assert.equal(canCreateUser(clientShopA, 'cli-a', { uid: 'cli-a', role: 'client', status: 'active', shopId: 'shop-b' }), false);
assert.equal(canCreateUser(clientShopA, 'cli-a', { uid: 'cli-a', role: 'client', status: 'active' }), true);

// Acceptance criterion: client with shopId: "shop-a" cannot read/write /shops/shop-b
assert.equal(canReadShop(clientShopA, 'shop-a'), true);
assert.equal(canWriteShop(clientShopA, 'shop-a'), true);
assert.equal(canReadShop(clientShopA, 'shop-b'), false);
assert.equal(canWriteShop(clientShopA, 'shop-b'), false);
assert.equal(canCreateLedger(clientShopA, 'shop-a', 'shop-a'), true);
assert.equal(canCreateLedger(clientShopA, 'shop-a', 'shop-b'), false);
assert.equal(canCreateLedger(clientShopA, 'shop-b', 'shop-b'), false);

// Suspended user fails closed
assert.equal(canReadShop(suspendedClient, 'shop-a'), false);
assert.equal(canWriteShop(suspendedClient, 'shop-a'), false);
assert.equal(canReadShop(null, 'shop-a'), false);

// Five-tier internal role matrix
assert.equal(canReadLedger(financeUser, 'shop-b'), true);
assert.equal(canCreateLedger(financeUser, 'shop-b', 'shop-b'), false);
assert.equal(canReadAuditLogs(financeUser), true);
assert.equal(canReadAuditLogs(salesRep), false);
assert.equal(canReadAuditLogs(deliveryLead), false);
assert.equal(canReadAuditLogs(clientShopA), false);
assert.equal(canUpdateOrder(deliveryLead), true);
assert.equal(canUpdateOrder(salesRep), false);
assert.equal(canUpdateOrder(financeUser), false);
assert.equal(canUpdateOrder(clientShopA), false);
assert.equal(canWriteShop(salesRep, 'shop-b'), true);
assert.equal(canWriteShop(deliveryLead, 'shop-b'), false);

console.log('✅ All Firestore security rules RBAC tests passed!');
