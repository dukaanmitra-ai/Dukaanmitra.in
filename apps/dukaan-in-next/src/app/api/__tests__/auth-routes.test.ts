import assert from 'assert';
import { NextRequest } from 'next/server';
import {
  verifyFirebaseRequest,
  verifyShopMembership,
  verifyCronSecret,
} from '../../../lib/api-auth';
import { POST as executeActionPost } from '../execute-action/route';
import { POST as parseTransactionPost } from '../parse-transaction/route';
import { POST as supabaseIngestPost } from '../supabase/ingest/route';
import { POST as createOrderPost } from '../create-order/route';
import { GET as cronSelfHealingGet } from '../cron/self-healing/route';

async function runTests() {
  // 1. verifyFirebaseRequest: missing / malformed / expired / valid
  const noAuth = await verifyFirebaseRequest(new Request('http://localhost/api/test', { method: 'POST' }));
  assert.strictEqual(noAuth.ok, false);
  if (!noAuth.ok) assert.strictEqual(noAuth.response.status, 401);

  const badHeader = await verifyFirebaseRequest(
    new Request('http://localhost/api/test', {
      method: 'POST',
      headers: { Authorization: 'Basic abc123' },
    })
  );
  assert.strictEqual(badHeader.ok, false);
  if (!badHeader.ok) assert.strictEqual(badHeader.response.status, 401);

  const expiredToken = await verifyFirebaseRequest(
    new Request('http://localhost/api/test', {
      method: 'POST',
      headers: { Authorization: 'Bearer expired.jwt.token' },
    }),
    {
      verifyIdToken: async () => {
        throw new Error('Firebase ID token has expired');
      },
    }
  );
  assert.strictEqual(expiredToken.ok, false);
  if (!expiredToken.ok) assert.strictEqual(expiredToken.response.status, 401);

  const validAuth = await verifyFirebaseRequest(
    new Request('http://localhost/api/test', {
      method: 'POST',
      headers: { Authorization: 'Bearer valid-token' },
    }),
    {
      verifyIdToken: async () => ({ uid: 'uid-owner-1', email: 'owner@shop.in' }),
    }
  );
  assert.strictEqual(validAuth.ok, true);
  if (validAuth.ok) {
    assert.strictEqual(validAuth.user.uid, 'uid-owner-1');
  }

  // 2. verifyShopMembership: cross-shop spoofing -> 403, owner -> owner, staff -> staff
  const mockDeps = {
    getShopDoc: async (shopId: string) => {
      if (shopId === 'shop-a') {
        return {
          exists: true,
          data: () => ({ owner_id: 'uid-owner-a', members: { 'uid-staff-a': 'staff' } }),
        };
      }
      return { exists: false, data: () => undefined };
    },
    getMemberDoc: async (shopId: string, uid: string) => {
      if (shopId === 'shop-a' && uid === 'uid-manager-a') {
        return { exists: true, data: () => ({ role: 'manager' }) };
      }
      return { exists: false, data: () => undefined };
    },
  };

  const crossShop = await verifyShopMembership('uid-owner-b', 'shop-a', mockDeps);
  assert.strictEqual(crossShop.ok, false);
  if (!crossShop.ok) assert.strictEqual(crossShop.response.status, 403);

  const ownerAccess = await verifyShopMembership('uid-owner-a', 'shop-a', mockDeps);
  assert.strictEqual(ownerAccess.ok, true);
  if (ownerAccess.ok) assert.strictEqual(ownerAccess.membership.role, 'owner');

  const staffAccess = await verifyShopMembership('uid-staff-a', 'shop-a', mockDeps);
  assert.strictEqual(staffAccess.ok, true);
  if (staffAccess.ok) assert.strictEqual(staffAccess.membership.role, 'staff');

  const managerAccess = await verifyShopMembership('uid-manager-a', 'shop-a', mockDeps);
  assert.strictEqual(managerAccess.ok, true);
  if (managerAccess.ok) assert.strictEqual(managerAccess.membership.role, 'manager');

  // 3. verifyCronSecret: unset -> 500, missing/wrong -> 401, valid -> ok
  const unsetCron = verifyCronSecret(new Request('http://localhost/api/cron/self-healing'), undefined);
  assert.strictEqual(unsetCron.ok, false);
  if (!unsetCron.ok) assert.strictEqual(unsetCron.response.status, 500);

  const missingCronAuth = verifyCronSecret(new Request('http://localhost/api/cron/self-healing'), 'super-secret');
  assert.strictEqual(missingCronAuth.ok, false);
  if (!missingCronAuth.ok) assert.strictEqual(missingCronAuth.response.status, 401);

  const wrongCronAuth = verifyCronSecret(
    new Request('http://localhost/api/cron/self-healing', {
      headers: { Authorization: 'Bearer wrong-secret' },
    }),
    'super-secret'
  );
  assert.strictEqual(wrongCronAuth.ok, false);
  if (!wrongCronAuth.ok) assert.strictEqual(wrongCronAuth.response.status, 401);

  const validCronAuth = verifyCronSecret(
    new Request('http://localhost/api/cron/self-healing', {
      headers: { Authorization: 'Bearer super-secret' },
    }),
    'super-secret'
  );
  assert.strictEqual(validCronAuth.ok, true);

  // 4. Actual Next.js route handlers reject unauthenticated requests with 401
  const routeChecks: Array<[string, () => Promise<Response>]> = [
    [
      'POST /api/execute-action',
      () =>
        executeActionPost(
          new NextRequest('http://localhost/api/execute-action', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              shopId: 'shop-a',
              action: { type: 'record_sale', payload: {} },
              actor: { id: 'spoofed', role: 'owner' },
            }),
          })
        ),
    ],
    [
      'POST /api/parse-transaction',
      () =>
        parseTransactionPost(
          new Request('http://localhost/api/parse-transaction', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: 'Ramesh 500 udhaar' }),
          })
        ),
    ],
    [
      'POST /api/supabase/ingest',
      () =>
        supabaseIngestPost(
          new NextRequest('http://localhost/api/supabase/ingest', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ source: 'test', payload: {} }),
          })
        ),
    ],
    [
      'POST /api/create-order',
      () =>
        createOrderPost(
          new Request('http://localhost/api/create-order', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ plan: 'pro', shopId: 'shop-a' }),
          })
        ),
    ],
  ];

  for (const [name, invoke] of routeChecks) {
    const res = await invoke();
    assert.strictEqual(res.status, 401, `${name} without auth must return 401, got ${res.status}`);
  }

  // 5. Cron route fails closed with 500 when CRON_SECRET is unset, 401 when wrong
  const origCron = process.env.CRON_SECRET;
  try {
    delete process.env.CRON_SECRET;
    const cronUnsetRes = await cronSelfHealingGet(new NextRequest('http://localhost/api/cron/self-healing'));
    assert.strictEqual(cronUnsetRes.status, 500, 'GET /api/cron/self-healing must return 500 when CRON_SECRET is unset');

    process.env.CRON_SECRET = 'expected-cron-secret';
    const cronWrongRes = await cronSelfHealingGet(
      new NextRequest('http://localhost/api/cron/self-healing', {
        headers: { Authorization: 'Bearer nope' },
      })
    );
    assert.strictEqual(cronWrongRes.status, 401, 'GET /api/cron/self-healing must return 401 for wrong secret');
  } finally {
    if (origCron === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = origCron;
  }

  console.log('✅ All dukaan-in-next auth & validation tests passed!');
}

runTests().catch((err) => {
  console.error('❌ dukaan-in-next auth & validation tests failed:', err);
  process.exit(1);
});
