import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';

// ============================================================================
// In-memory Firestore & Firebase Admin Auth mocks
// ============================================================================

type DocData = Record<string, any>;

const store = new Map<string, DocData>();
const auditLogs: DocData[] = [];
const sentWhatsAppMessages: Array<{ to: string; text: string }> = [];
let autoIdCounter = 1;

function resetStore() {
  store.clear();
  auditLogs.length = 0;
  sentWhatsAppMessages.length = 0;
  autoIdCounter = 1;
}

function applyFieldUpdates(target: DocData, updates: DocData): DocData {
  const next = { ...target };
  for (const [key, value] of Object.entries(updates)) {
    if (value && typeof value === 'object' && '__increment' in value) {
      const prev = typeof next[key] === 'number' ? next[key] : 0;
      next[key] = prev + value.__increment;
    } else {
      next[key] = value;
    }
  }
  return next;
}

function makeDocRef(docPath: string) {
  const segments = docPath.split('/');
  const id = segments[segments.length - 1];
  return {
    id,
    path: docPath,
    collection: (sub: string) => makeCollectionRef(`${docPath}/${sub}`),
    async get() {
      const data = store.get(docPath);
      return {
        id,
        exists: data !== undefined,
        data: () => (data ? { ...data } : undefined),
      };
    },
    async set(data: DocData) {
      store.set(docPath, { ...data });
    },
    async update(updates: DocData) {
      const existing = store.get(docPath) || {};
      store.set(docPath, applyFieldUpdates(existing, updates));
    },
  };
}

function makeCollectionRef(colPath: string) {
  return {
    doc(id?: string) {
      const docId = id ?? `auto_${autoIdCounter++}`;
      return makeDocRef(`${colPath}/${docId}`);
    },
  };
}

const mockAdminDb = {
  collection: (name: string) => makeCollectionRef(name),
  async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
    const tx = {
      get: (ref: any) => ref.get(),
      set: (ref: any, data: DocData) => {
        store.set(ref.path, { ...data });
      },
      update: (ref: any, updates: DocData) => {
        const existing = store.get(ref.path) || {};
        store.set(ref.path, applyFieldUpdates(existing, updates));
      },
    };
    return await fn(tx);
  },
};

const tokenMap = new Map<string, { uid: string; email?: string; auth_time?: number; iat?: number }>();

const mockAdminAuth = {
  async verifyIdToken(token: string) {
    const decoded = tokenMap.get(token);
    if (!decoded) {
      throw new Error('Invalid token');
    }
    return decoded;
  },
};

// Register module mocks before importing application modules
mock.module('@/lib/firebase-admin', {
  namedExports: {
    adminDb: mockAdminDb,
    adminAuth: mockAdminAuth,
  },
});

mock.module('firebase-admin/firestore', {
  namedExports: {
    FieldValue: {
      serverTimestamp: () => new Date().toISOString(),
      increment: (n: number) => ({ __increment: n }),
    },
  },
});

mock.module('@/lib/modules/audit/services/audit-service', {
  namedExports: {
    AuditService: {
      async log(details: DocData) {
        auditLogs.push(details);
      },
    },
  },
});

mock.module('@/lib/services/server-event-publisher', {
  namedExports: {
    async publishServerEvent() {
      return { success: true, status: 200 };
    },
  },
});

mock.module('@/ai/flows/transaction-parser-flow', {
  namedExports: {
    async parseTransaction({ query }: { query: string }) {
      return {
        phone: '9876543210',
        customer_name: 'Ravi',
        amount: 500,
        items: query,
        type: 'credit' as const,
        confidence_score: 0.96,
      };
    },
  },
});

mock.module('@/lib/services/context-loader', {
  namedExports: {
    async loadShopAndContextByShopCode(shopCode: string) {
      return {
        success: true,
        shop: { id: shopCode, status: 'active' },
        shopContext: { name: `Shop ${shopCode}` },
      };
    },
  },
});

mock.module('@/lib/services/whatsapp', {
  namedExports: {
    async sendWhatsAppMessage(to: string, text: string) {
      sentWhatsAppMessages.push({ to, text });
    },
  },
});

mock.module('@/ai/flows/whatsapp-agent-flow', {
  namedExports: {
    async anigravityAgent() {
      return {
        intent: 'unknown',
        confidence: 0.5,
        response: 'Fallback response',
        escalate: false,
      };
    },
  },
});

// Dynamically import modules under test after mocks are registered
const { requireVerifiedActor, AuthGuardError } = await import('@/lib/server-auth');
const { executeAction, approveProposal } = await import('@/lib/services/action-engine');
const { LedgerService } = await import('@/lib/modules/ledger/services/ledger-service');
const { POST: executeActionPost } = await import('@/app/api/execute-action/route');
const { POST: parseTransactionPost } = await import('@/app/api/parse-transaction/route');
const { processMessage } = await import('@/lib/services/agent-runner');

function makeJsonRequest(url: string, body: unknown, token?: string): Request {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (token) {
    headers['authorization'] = `Bearer ${token}`;
  }
  return new Request(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
}

function getLedgerEntriesForShop(shopId: string): DocData[] {
  const prefix = `shops/${shopId}/ledger/`;
  return [...store.entries()]
    .filter(([k]) => k.startsWith(prefix))
    .map(([, v]) => v);
}

function getInsightsForShop(shopId: string): DocData[] {
  const prefix = `shops/${shopId}/insights/`;
  return [...store.entries()]
    .filter(([k]) => k.startsWith(prefix))
    .map(([, v]) => v);
}

describe('Next.js Server Auth & Proposal Gates', () => {
  beforeEach(() => {
    resetStore();
    tokenMap.clear();

    const nowSec = Math.floor(Date.now() / 1000);
    store.set('shops/SHOPA', { id: 'SHOPA', status: 'active' });
    store.set('shops/SHOPB', { id: 'SHOPB', status: 'active' });
    store.set('interactions/msg_1', { id: 'msg_1', processing_status: 'received' });

    // Seed users
    store.set('users/owner-a', { uid: 'owner-a', role: 'owner', shopId: 'SHOPA', status: 'active' });
    store.set('users/manager-a', { uid: 'manager-a', role: 'manager', shopId: 'SHOPA', status: 'active' });
    store.set('users/staff-a', { uid: 'staff-a', role: 'staff', shopId: 'SHOPA', status: 'active' });
    store.set('users/growth-a', { uid: 'growth-a', role: 'growth', shopId: 'SHOPA', status: 'active' });
    store.set('users/owner-b', { uid: 'owner-b', role: 'owner', shopId: 'SHOPB', status: 'active' });
    store.set('users/suspended-a', { uid: 'suspended-a', role: 'owner', shopId: 'SHOPA', status: 'suspended' });
    store.set('users/revoked-a', {
      uid: 'revoked-a',
      role: 'owner',
      shopId: 'SHOPA',
      status: 'active',
      sessionRevokedAt: new Date((nowSec + 60) * 1000).toISOString(),
    });

    tokenMap.set('tok-owner-a', { uid: 'owner-a', auth_time: nowSec });
    tokenMap.set('tok-manager-a', { uid: 'manager-a', auth_time: nowSec });
    tokenMap.set('tok-staff-a', { uid: 'staff-a', auth_time: nowSec });
    tokenMap.set('tok-growth-a', { uid: 'growth-a', auth_time: nowSec });
    tokenMap.set('tok-owner-b', { uid: 'owner-b', auth_time: nowSec });
    tokenMap.set('tok-suspended-a', { uid: 'suspended-a', auth_time: nowSec });
    tokenMap.set('tok-revoked-a', { uid: 'revoked-a', auth_time: nowSec });
  });

  it('requireVerifiedActor rejects missing, invalid, revoked tokens (401) and suspended users (403)', async () => {
    await assert.rejects(
      () => requireVerifiedActor(makeJsonRequest('http://localhost/api/test', {})),
      (err: any) => err instanceof AuthGuardError && err.status === 401
    );

    await assert.rejects(
      () => requireVerifiedActor(makeJsonRequest('http://localhost/api/test', {}, 'bad-token')),
      (err: any) => err instanceof AuthGuardError && err.status === 401
    );

    await assert.rejects(
      () => requireVerifiedActor(makeJsonRequest('http://localhost/api/test', {}, 'tok-revoked-a')),
      (err: any) => err instanceof AuthGuardError && err.status === 401
    );

    await assert.rejects(
      () => requireVerifiedActor(makeJsonRequest('http://localhost/api/test', {}, 'tok-suspended-a')),
      (err: any) => err instanceof AuthGuardError && err.status === 403
    );

    const verified = await requireVerifiedActor(makeJsonRequest('http://localhost/api/test', {}, 'tok-owner-a'));
    assert.equal(verified.id, 'owner-a');
    assert.equal(verified.role, 'owner');
    assert.equal(verified.shopId, 'SHOPA');
    assert.equal(verified.verified, true);
  });

  it('POST /api/execute-action returns 401 without Bearer token and 403 on cross-tenant or non-approver role', async () => {
    // 1. Unauthenticated -> 401
    const unauthRes = await executeActionPost(
      makeJsonRequest('http://localhost/api/execute-action', {
        proposalId: 'prop_1',
        actor: { id: 'owner', role: 'owner', shopId: 'SHOPA' },
      }) as any
    );
    assert.equal(unauthRes.status, 401);

    // 2. Cross-tenant shopId -> 403
    const crossRes = await executeActionPost(
      makeJsonRequest('http://localhost/api/execute-action', {
        proposalId: 'prop_1',
        shopId: 'SHOPB',
      }, 'tok-owner-a') as any
    );
    assert.equal(crossRes.status, 403);

    // 3. Non-approver role (staff & growth) with spoofed owner actor -> 403
    for (const token of ['tok-staff-a', 'tok-growth-a']) {
      const roleRes = await executeActionPost(
        makeJsonRequest('http://localhost/api/execute-action', {
          proposalId: 'prop_1',
          shopId: 'SHOPA',
          actor: { id: 'owner-a', role: 'owner', shopId: 'SHOPA' },
        }, token) as any
      );
      assert.equal(roleRes.status, 403);
    }

    // 4. Verified owner without proposalId -> 400 and zero ledger writes
    const noPropRes = await executeActionPost(
      makeJsonRequest('http://localhost/api/execute-action', {
        shopId: 'SHOPA',
        action: {
          type: 'ADD_LEDGER_ENTRY',
          payload: {
            shopId: 'SHOPA',
            customerPhone: '9876543210',
            transaction: { amount: 500, type: 'credit' },
          },
        },
      }, 'tok-owner-a') as any
    );
    assert.equal(noPropRes.status, 400);
    assert.equal(getLedgerEntriesForShop('SHOPA').length, 0);
  });

  it('POST /api/parse-transaction returns 401 unauthenticated, 403 on cross-tenant/non-merchant, 200 when valid', async () => {
    const unauth = await parseTransactionPost(makeJsonRequest('http://localhost/api/parse-transaction', { query: 'Ravi 500 udhaar' }));
    assert.equal(unauth.status, 401);

    const crossTenant = await parseTransactionPost(
      makeJsonRequest('http://localhost/api/parse-transaction', { query: 'Ravi 500 udhaar', shopId: 'SHOPB' }, 'tok-owner-a')
    );
    assert.equal(crossTenant.status, 403);

    const nonMerchant = await parseTransactionPost(
      makeJsonRequest('http://localhost/api/parse-transaction', { query: 'Ravi 500 udhaar', shopId: 'SHOPA' }, 'tok-growth-a')
    );
    assert.equal(nonMerchant.status, 403);

    const valid = await parseTransactionPost(
      makeJsonRequest('http://localhost/api/parse-transaction', { query: 'Ravi 500 udhaar', shopId: 'SHOPA' }, 'tok-staff-a')
    );
    assert.equal(valid.status, 200);
    const json = await valid.json();
    assert.equal(json.shopId, 'SHOPA');
    assert.equal(json.amount, 500);
  });

  it('Deterministic WhatsApp message creates pending proposal and commits ledger entry once upon owner approval', async () => {
    await processMessage({
      from: '9876543210',
      to: 'bot',
      text: '#SHOPA 500 udhaar doodh',
      messageId: 'msg_1',
    });

    // Zero direct ledger writes
    assert.equal(getLedgerEntriesForShop('SHOPA').length, 0);

    // One pending ACTION_REQUIRED proposal created
    const insights = getInsightsForShop('SHOPA');
    assert.equal(insights.length, 1);
    assert.equal(insights[0].type, 'ACTION_REQUIRED');
    assert.equal(insights[0].status, 'pending_approval');
    const proposalId = insights[0].id;

    // Cross-tenant owner cannot approve it
    const crossApprove = await executeActionPost(
      makeJsonRequest('http://localhost/api/execute-action', { proposalId, shopId: 'SHOPA' }, 'tok-owner-b') as any
    );
    assert.equal(crossApprove.status, 403);
    assert.equal(getLedgerEntriesForShop('SHOPA').length, 0);

    // Verified owner approves via POST /api/execute-action
    const approveRes = await executeActionPost(
      makeJsonRequest('http://localhost/api/execute-action', { proposalId, shopId: 'SHOPA' }, 'tok-owner-a') as any
    );
    assert.equal(approveRes.status, 200);
    const approveBody = await approveRes.json();
    assert.equal(approveBody.success, true);
    assert.equal(approveBody.status, 'approved');
    assert.equal(getLedgerEntriesForShop('SHOPA').length, 1);
    assert.equal(getLedgerEntriesForShop('SHOPA')[0].proposalId, proposalId);

    // Duplicate approval returns 409 and does not double-write ledger
    const dupRes = await executeActionPost(
      makeJsonRequest('http://localhost/api/execute-action', { proposalId, shopId: 'SHOPA' }, 'tok-owner-a') as any
    );
    assert.equal(dupRes.status, 409);
    assert.equal(getLedgerEntriesForShop('SHOPA').length, 1);
  });

  it('executeAction always creates a proposal even for owner, and LedgerService rejects system/unverified writes', async () => {
    const res = await executeAction(
      {
        type: 'ADD_LEDGER_ENTRY',
        payload: {
          shopId: 'SHOPA',
          customerPhone: '9876543210',
          transaction: { customer_name: 'Ravi', amount: 250, items: 'Atta', type: 'credit' },
        },
      },
      { id: 'owner-a', role: 'owner', shopId: 'SHOPA', verified: true }
    );
    assert.equal(res.success, true);
    assert.equal(res.status, 'pending_approval');
    assert.ok(res.proposalId);
    assert.equal(getLedgerEntriesForShop('SHOPA').length, 0);

    // Direct system write rejected
    await assert.rejects(() =>
      LedgerService.addEntry(
        { id: 'system', role: 'system', shopId: 'SHOPA', verified: true },
        'SHOPA',
        { customerPhone: '9876543210', amount: 250, type: 'credit', source: 'whatsapp' },
        'corr-1',
        { approvedProposalId: 'prop_fake' }
      )
    );

    // Unverified owner rejected
    await assert.rejects(() =>
      LedgerService.addEntry(
        { id: 'owner-a', role: 'owner', shopId: 'SHOPA' },
        'SHOPA',
        { customerPhone: '9876543210', amount: 250, type: 'credit', source: 'app-ai' },
        'corr-2',
        { approvedProposalId: 'prop_fake' }
      )
    );

    // Missing approvedProposalId rejected
    await assert.rejects(() =>
      LedgerService.addEntry(
        { id: 'owner-a', role: 'owner', shopId: 'SHOPA', verified: true },
        'SHOPA',
        { customerPhone: '9876543210', amount: 250, type: 'credit', source: 'app-ai' },
        'corr-3'
      )
    );

    // Approving through approveProposal succeeds
    const approved = await approveProposal(res.proposalId!, {
      id: 'manager-a',
      role: 'manager',
      shopId: 'SHOPA',
      verified: true,
    });
    assert.equal(approved.success, true);
    assert.equal(getLedgerEntriesForShop('SHOPA').length, 1);
  });
});
