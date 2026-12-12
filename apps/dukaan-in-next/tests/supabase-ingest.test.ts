import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractBearerToken,
  handleSupabaseIngest,
  isValidServerSecret,
  type IngestRequestLike,
} from '../src/lib/supabase-ingest';
import { insertSupabaseRow } from '../src/lib/supabase';

function createMockRequest(
  body: unknown,
  authHeader?: string | null
): IngestRequestLike {
  return {
    headers: {
      get(name: string) {
        if (name.toLowerCase() === 'authorization') {
          return authHeader ?? null;
        }
        return null;
      },
    },
    async json() {
      if (body instanceof Error) {
        throw body;
      }
      return body;
    },
  };
}

test('extractBearerToken parses valid Bearer headers and rejects malformed values', () => {
  assert.equal(extractBearerToken(null), null);
  assert.equal(extractBearerToken(''), null);
  assert.equal(extractBearerToken('Basic abc123'), null);
  assert.equal(extractBearerToken('Bearer '), null);
  assert.equal(extractBearerToken('Bearer token-1 token-2'), null);
  assert.equal(extractBearerToken('Bearer valid-token-123'), 'valid-token-123');
  assert.equal(extractBearerToken('bearer valid-token-123'), 'valid-token-123');
});

test('isValidServerSecret fails closed when secret is unset and validates exact match', () => {
  assert.equal(isValidServerSecret('any-token', undefined), false);
  assert.equal(isValidServerSecret('any-token', ''), false);
  assert.equal(isValidServerSecret('any-token', '   '), false);
  assert.equal(isValidServerSecret('wrong-secret', 'top-secret'), false);
  assert.equal(isValidServerSecret('top-secret', 'top-secret'), true);
});

test('POST /api/supabase/ingest returns 401 for unauthenticated requests without writing', async () => {
  let insertCalls = 0;
  const req = createMockRequest({
    eventType: 'audit_probe',
    shopId: 'dummy-shop-001',
    source: 'audit',
    payload: { marker: 'inert-test' },
  });

  const res = await handleSupabaseIngest(req, {
    serverSecret: undefined,
    insertRow: async () => {
      insertCalls += 1;
    },
  });

  assert.equal(res.status, 401);
  assert.equal(res.body.message, 'Unauthorized');
  assert.equal(insertCalls, 0);
});

test('POST /api/supabase/ingest returns 401 for invalid or expired Firebase tokens', async () => {
  let insertCalls = 0;
  const req = createMockRequest(
    {
      eventType: 'order_created',
      shopId: 'shop-1',
    },
    'Bearer expired-or-revoked-token'
  );

  const res = await handleSupabaseIngest(req, {
    serverSecret: '',
    verifyIdToken: async () => {
      throw new Error('Firebase ID token has expired');
    },
    insertRow: async () => {
      insertCalls += 1;
    },
  });

  assert.equal(res.status, 401);
  assert.equal(res.body.message, 'Unauthorized');
  assert.equal(insertCalls, 0);
});

test('POST /api/supabase/ingest returns 400 when authenticated user omits shopId', async () => {
  let insertCalls = 0;
  const req = createMockRequest(
    {
      eventType: 'order_created',
      source: 'web',
    },
    'Bearer valid-user-token'
  );

  const res = await handleSupabaseIngest(req, {
    serverSecret: '',
    verifyIdToken: async () => ({ uid: 'user-1' }),
    verifyShopOwnership: async () => true,
    insertRow: async () => {
      insertCalls += 1;
    },
  });

  assert.equal(res.status, 400);
  assert.equal(res.body.message, 'shopId is required');
  assert.equal(insertCalls, 0);
});

test('POST /api/supabase/ingest returns 403 for cross-tenant shopId access', async () => {
  let insertCalls = 0;
  const req = createMockRequest(
    {
      eventType: 'order_created',
      shopId: 'shop-owned-by-someone-else',
      payload: { amount: 500 },
    },
    'Bearer valid-user-token'
  );

  const res = await handleSupabaseIngest(req, {
    serverSecret: '',
    verifyIdToken: async () => ({ uid: 'user-1' }),
    verifyShopOwnership: async (shopId, uid) =>
      shopId === 'shop-owned-by-user-1' && uid === 'user-1',
    insertRow: async () => {
      insertCalls += 1;
    },
  });

  assert.equal(res.status, 403);
  assert.equal(res.body.message, 'Forbidden');
  assert.equal(insertCalls, 0);
});

test('POST /api/supabase/ingest succeeds for authorized shop owner', async () => {
  const writes: Array<{ table: string; row: Record<string, unknown> }> = [];
  const req = createMockRequest(
    {
      eventType: 'order_created',
      shopId: 'shop-owned-by-user-1',
      source: 'dashboard',
      payload: { amount: 950 },
    },
    'Bearer valid-user-token'
  );

  const res = await handleSupabaseIngest(req, {
    serverSecret: '',
    verifyIdToken: async () => ({ uid: 'user-1' }),
    verifyShopOwnership: async (shopId, uid) =>
      shopId === 'shop-owned-by-user-1' && uid === 'user-1',
    insertRow: async (table, row) => {
      writes.push({ table, row });
    },
  });

  assert.equal(res.status, 200);
  assert.equal(res.body.message, 'Data injected to Supabase successfully.');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].table, 'ingestion_events');
  assert.equal(writes[0].row.shop_id, 'shop-owned-by-user-1');
  assert.equal(writes[0].row.event_type, 'order_created');
  assert.equal(writes[0].row.source, 'dashboard');
});

test('POST /api/supabase/ingest succeeds for valid server-to-server secret', async () => {
  const writes: Array<{ table: string; row: Record<string, unknown> }> = [];
  const req = createMockRequest(
    {
      eventType: 'system_heartbeat',
      source: 'cron',
    },
    'Bearer internal-ingest-secret'
  );

  const res = await handleSupabaseIngest(req, {
    serverSecret: 'internal-ingest-secret',
    verifyIdToken: async () => {
      throw new Error('Should not verify Firebase token when server secret matches');
    },
    insertRow: async (table, row) => {
      writes.push({ table, row });
    },
  });

  assert.equal(res.status, 200);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].table, 'ingestion_events');
  assert.equal(writes[0].row.shop_id, null);
});

test('POST /api/supabase/ingest does not leak raw Supabase error details in HTTP 500', async () => {
  const req = createMockRequest(
    {
      eventType: 'order_created',
      shopId: 'shop-owned-by-user-1',
    },
    'Bearer valid-user-token'
  );

  const res = await handleSupabaseIngest(req, {
    serverSecret: '',
    verifyIdToken: async () => ({ uid: 'user-1' }),
    verifyShopOwnership: async () => true,
    insertRow: async () => {
      throw new Error(
        'Supabase request failed (500): sensitive internal postgres detail'
      );
    },
  });

  assert.equal(res.status, 500);
  assert.equal(res.body.message, 'Internal server error');
  assert.ok(!JSON.stringify(res.body).includes('postgres'));
});

test('insertSupabaseRow rejects tables outside the allowlist', async () => {
  await assert.rejects(
    async () => {
      await insertSupabaseRow('users' as 'ingestion_events', { email: 'x@y.com' });
    },
    /Disallowed Supabase table: users/
  );
});
