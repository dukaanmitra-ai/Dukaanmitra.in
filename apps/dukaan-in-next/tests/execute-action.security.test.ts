import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const appRoot = path.resolve(__dirname, '..');
const srcRoot = path.join(appRoot, 'src');

type StoredDoc = Record<string, unknown>;

interface VerifyCall {
  token: string;
  checkRevoked: boolean | undefined;
}

class InMemoryFirestore {
  docs = new Map<string, StoredDoc>();
  private autoIdCounter = 0;

  reset() {
    this.docs.clear();
    this.autoIdCounter = 0;
  }

  seed(docPath: string, data: StoredDoc) {
    this.docs.set(docPath, { ...data });
  }

  getByPrefix(prefix: string): Array<{ path: string; data: StoredDoc }> {
    const results: Array<{ path: string; data: StoredDoc }> = [];
    for (const [key, value] of this.docs.entries()) {
      if (key.startsWith(prefix)) {
        results.push({ path: key, data: value });
      }
    }
    return results;
  }

  private createDocRef(docPath: string) {
    const parts = docPath.split('/');
    const id = parts[parts.length - 1];
    const db = this;

    return {
      id,
      path: docPath,
      async get() {
        const data = db.docs.get(docPath);
        return {
          exists: data !== undefined,
          data: () => (data ? { ...data } : undefined),
        };
      },
      async set(data: StoredDoc) {
        db.docs.set(docPath, { ...data });
      },
      async update(data: StoredDoc) {
        const existing = db.docs.get(docPath) || {};
        db.docs.set(docPath, { ...existing, ...data });
      },
      collection(subCollection: string) {
        return db.createCollectionRef(`${docPath}/${subCollection}`);
      },
    };
  }

  private createCollectionRef(collectionPath: string) {
    const db = this;
    return {
      doc(id?: string) {
        const docId = id ?? `auto-id-${++db.autoIdCounter}`;
        return db.createDocRef(`${collectionPath}/${docId}`);
      },
    };
  }

  collection(name: string) {
    return this.createCollectionRef(name);
  }

  async runTransaction<T>(
    updateFunction: (tx: {
      get: (ref: ReturnType<InMemoryFirestore['createDocRef']>) => Promise<{ exists: boolean; data: () => StoredDoc | undefined }>;
      set: (ref: ReturnType<InMemoryFirestore['createDocRef']>, data: StoredDoc) => void;
      update: (ref: ReturnType<InMemoryFirestore['createDocRef']>, data: StoredDoc) => void;
    }) => Promise<T>
  ): Promise<T> {
    const pendingOps: Array<() => void> = [];
    const tx = {
      get: async (ref: ReturnType<InMemoryFirestore['createDocRef']>) => ref.get(),
      set: (ref: ReturnType<InMemoryFirestore['createDocRef']>, data: StoredDoc) => {
        pendingOps.push(() => {
          this.docs.set(ref.path, { ...data });
        });
      },
      update: (ref: ReturnType<InMemoryFirestore['createDocRef']>, data: StoredDoc) => {
        pendingOps.push(() => {
          const existing = this.docs.get(ref.path) || {};
          this.docs.set(ref.path, { ...existing, ...data });
        });
      },
    };

    const result = await updateFunction(tx);
    for (const op of pendingOps) {
      op();
    }
    return result;
  }
}

const fakeDb = new InMemoryFirestore();
const verifyCalls: VerifyCall[] = [];
let verifyIdTokenImpl: (token: string, checkRevoked?: boolean) => Promise<{ uid: string }> = async () => {
  throw new Error('auth/invalid-id-token');
};

const harness = {
  adminDb: fakeDb,
  adminAuth: {
    verifyIdToken: async (token: string, checkRevoked?: boolean) => {
      verifyCalls.push({ token, checkRevoked });
      return verifyIdTokenImpl(token, checkRevoked);
    },
  },
};

(globalThis as Record<string, unknown>).__EXECUTE_ACTION_TEST_HARNESS__ = harness;

function resolveTsFile(basePath: string): string | null {
  const candidates = [
    basePath,
    `${basePath}.ts`,
    `${basePath}.tsx`,
    `${basePath}.js`,
    path.join(basePath, 'index.ts'),
    path.join(basePath, 'index.tsx'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'next/server') {
      return nextResolve('next/server.js', context);
    }

    if (specifier === '@/lib/firebase-admin') {
      return {
        shortCircuit: true,
        url: 'mock:firebase-admin',
      };
    }

    if (specifier === '@/docs/backend-types') {
      return {
        shortCircuit: true,
        url: 'mock:backend-types',
      };
    }

    if (specifier.startsWith('@/')) {
      const target = resolveTsFile(path.join(srcRoot, specifier.slice(2)));
      if (target) {
        return {
          shortCircuit: true,
          url: pathToFileURL(target).href,
        };
      }
    }

    if (
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      context.parentURL?.startsWith('file://')
    ) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      const target = resolveTsFile(path.resolve(parentDir, specifier));
      if (target) {
        return {
          shortCircuit: true,
          url: pathToFileURL(target).href,
        };
      }
    }

    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === 'mock:firebase-admin') {
      return {
        shortCircuit: true,
        format: 'module',
        source: `
          const harness = globalThis.__EXECUTE_ACTION_TEST_HARNESS__;
          export const adminDb = harness.adminDb;
          export const adminAuth = harness.adminAuth;
        `,
      };
    }
    if (url === 'mock:backend-types') {
      return {
        shortCircuit: true,
        format: 'module',
        source: 'export const LedgerEntry = undefined;',
      };
    }
    return nextLoad(url, context);
  },
});

const { NextRequest } = await import('next/server.js');
const { POST } = await import('../src/app/api/execute-action/route.ts');

function makeActionBody(shopId: string, extra?: Record<string, unknown>) {
  return {
    action: {
      type: 'ADD_LEDGER_ENTRY',
      payload: {
        shopId,
        customerPhone: '910000000001',
        transaction: {
          customer_name: 'Canary',
          amount: 100,
          items: 'sugar',
          type: 'credit',
        },
      },
    },
    ...extra,
  };
}

function makeRequest(body: unknown, authHeader?: string) {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (authHeader !== undefined) {
    headers['Authorization'] = authHeader;
  }
  return new NextRequest('http://127.0.0.1:3000/api/execute-action/', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
}

describe('POST /api/execute-action security', () => {
  beforeEach(() => {
    fakeDb.reset();
    verifyCalls.length = 0;
    verifyIdTokenImpl = async () => {
      throw new Error('auth/invalid-id-token');
    };

    fakeDb.seed('shops/shop-canary-1', { status: 'active', owner_id: 'uid-owner-1' });
    fakeDb.seed('shops/shop-other-2', { status: 'active', owner_id: 'uid-owner-2' });
  });

  it('rejects unauthenticated request with self-asserted super_admin actor (HTTP 401, zero writes)', async () => {
    const req = makeRequest(
      makeActionBody('shop-canary-1', {
        actor: { id: 'unauth-test', role: 'super_admin', shopId: 'other-shop-999' },
      })
    );

    const res = await POST(req);
    assert.equal(res.status, 401);
    assert.equal(verifyCalls.length, 0);
    assert.equal(fakeDb.getByPrefix('shops/shop-canary-1/ledger/').length, 0);
  });

  it('rejects malformed Authorization headers (HTTP 401)', async () => {
    for (const header of ['', 'Basic dXNlcjpwYXNz', 'Bearer ', 'Bearer']) {
      const res = await POST(makeRequest(makeActionBody('shop-canary-1'), header));
      assert.equal(res.status, 401);
    }
    assert.equal(verifyCalls.length, 0);
    assert.equal(fakeDb.getByPrefix('shops/shop-canary-1/ledger/').length, 0);
  });

  it('rejects invalid or revoked ID token and checks revocation (HTTP 401)', async () => {
    verifyIdTokenImpl = async () => {
      const err = new Error('Firebase ID token has been revoked.');
      (err as { code?: string }).code = 'auth/id-token-revoked';
      throw err;
    };

    const res = await POST(makeRequest(makeActionBody('shop-canary-1'), 'Bearer revoked-token-123'));
    assert.equal(res.status, 401);
    assert.equal(verifyCalls.length, 1);
    assert.equal(verifyCalls[0].token, 'revoked-token-123');
    assert.equal(verifyCalls[0].checkRevoked, true);
    assert.equal(fakeDb.getByPrefix('shops/shop-canary-1/ledger/').length, 0);
  });

  it('rejects authenticated user with missing Firestore profile (HTTP 403)', async () => {
    verifyIdTokenImpl = async () => ({ uid: 'uid-missing-profile' });

    const res = await POST(makeRequest(makeActionBody('shop-canary-1'), 'Bearer valid-token'));
    assert.equal(res.status, 403);
    assert.equal(fakeDb.getByPrefix('shops/shop-canary-1/ledger/').length, 0);
  });

  it('rejects authenticated user with inactive profile (HTTP 403)', async () => {
    verifyIdTokenImpl = async () => ({ uid: 'uid-suspended' });
    fakeDb.seed('users/uid-suspended', {
      uid: 'uid-suspended',
      role: 'owner',
      shopId: 'shop-canary-1',
      status: 'suspended',
    });

    const res = await POST(makeRequest(makeActionBody('shop-canary-1'), 'Bearer valid-token'));
    assert.equal(res.status, 403);
    assert.equal(fakeDb.getByPrefix('shops/shop-canary-1/ledger/').length, 0);
  });

  it('rejects disallowed roles including system and franchise_admin over HTTP (HTTP 403)', async () => {
    for (const role of ['system', 'franchise_admin', '', undefined]) {
      const uid = `uid-role-${String(role)}`;
      verifyIdTokenImpl = async () => ({ uid });
      fakeDb.seed(`users/${uid}`, {
        uid,
        role,
        shopId: 'shop-canary-1',
        status: 'active',
      });

      const res = await POST(makeRequest(makeActionBody('shop-canary-1'), 'Bearer valid-token'));
      assert.equal(res.status, 403, `Expected 403 for role=${String(role)}`);
    }
    assert.equal(fakeDb.getByPrefix('shops/shop-canary-1/ledger/').length, 0);
  });

  it('rejects active owner targeting another shop even with spoofed actor in body (HTTP 403)', async () => {
    verifyIdTokenImpl = async () => ({ uid: 'uid-owner-1' });
    fakeDb.seed('users/uid-owner-1', {
      uid: 'uid-owner-1',
      role: 'owner',
      shopId: 'shop-canary-1',
      status: 'active',
    });

    const res = await POST(
      makeRequest(
        makeActionBody('shop-other-2', {
          actor: { id: 'spoof', role: 'super_admin', shopId: 'shop-other-2' },
        }),
        'Bearer valid-owner-token'
      )
    );

    assert.equal(res.status, 403);
    assert.equal(fakeDb.getByPrefix('shops/shop-other-2/ledger/').length, 0);
  });

  it('allows active shop owner for their own shop and derives actor server-side (HTTP 200)', async () => {
    verifyIdTokenImpl = async () => ({ uid: 'uid-owner-1' });
    fakeDb.seed('users/uid-owner-1', {
      uid: 'uid-owner-1',
      role: 'owner',
      shopId: 'shop-canary-1',
      status: 'active',
    });

    // Even if a caller passes a bogus actor object, it must be ignored.
    const res = await POST(
      makeRequest(
        makeActionBody('shop-canary-1', {
          actor: { id: 'spoofed-id', role: 'super_admin', shopId: 'other-shop' },
        }),
        'Bearer valid-owner-token'
      )
    );

    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.success, true);

    const ledgerEntries = fakeDb.getByPrefix('shops/shop-canary-1/ledger/');
    assert.equal(ledgerEntries.length, 1);
    assert.equal(ledgerEntries[0].data.actorId, 'uid-owner-1');
    assert.equal(ledgerEntries[0].data.shop_id, 'shop-canary-1');

    const auditLogs = fakeDb.getByPrefix('auditLogs/');
    assert.equal(auditLogs.length, 1);
    assert.equal(auditLogs[0].data.actorId, 'uid-owner-1');
    assert.equal(auditLogs[0].data.actorRole, 'owner');
  });

  it('allows active shop staff for their own shop (HTTP 200)', async () => {
    verifyIdTokenImpl = async () => ({ uid: 'uid-staff-1' });
    fakeDb.seed('users/uid-staff-1', {
      uid: 'uid-staff-1',
      role: 'staff',
      shopId: 'shop-canary-1',
      status: 'active',
    });

    const res = await POST(makeRequest(makeActionBody('shop-canary-1'), 'Bearer valid-staff-token'));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.success, true);

    const ledgerEntries = fakeDb.getByPrefix('shops/shop-canary-1/ledger/');
    assert.equal(ledgerEntries.length, 1);
    assert.equal(ledgerEntries[0].data.actorId, 'uid-staff-1');
  });

  it('allows active super_admin across shops (HTTP 200)', async () => {
    verifyIdTokenImpl = async () => ({ uid: 'uid-super-admin' });
    fakeDb.seed('users/uid-super-admin', {
      uid: 'uid-super-admin',
      role: 'super_admin',
      status: 'active',
    });

    const res = await POST(makeRequest(makeActionBody('shop-other-2'), 'Bearer valid-admin-token'));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.success, true);

    const ledgerEntries = fakeDb.getByPrefix('shops/shop-other-2/ledger/');
    assert.equal(ledgerEntries.length, 1);
    assert.equal(ledgerEntries[0].data.actorId, 'uid-super-admin');
  });

  it('allows active finance role for their own shop and updates insight status instead of deleting (HTTP 200)', async () => {
    verifyIdTokenImpl = async () => ({ uid: 'uid-finance-1' });
    fakeDb.seed('users/uid-finance-1', {
      uid: 'uid-finance-1',
      role: 'finance',
      shopId: 'shop-canary-1',
      status: 'active',
    });
    fakeDb.seed('shops/shop-canary-1/insights/ins-1', {
      title: 'Pending ledger action',
      status: 'pending_approval',
      isRead: false,
    });

    const res = await POST(
      makeRequest(
        makeActionBody('shop-canary-1', {
          insightId: 'ins-1',
          decision: 'approve',
          decisionNotes: 'Verified by finance',
        }),
        'Bearer valid-finance-token'
      )
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.success, true);

    const insightSnap = await fakeDb.collection('shops').doc('shop-canary-1').collection('insights').doc('ins-1').get();
    assert.equal(insightSnap.exists, true);
    assert.equal(insightSnap.data()?.status, 'approved');
    assert.equal(insightSnap.data()?.resolved_by, 'uid-finance-1');
  });

  it('rejects a proposal cleanly without executing ledger mutation and preserves insight document (HTTP 200)', async () => {
    verifyIdTokenImpl = async () => ({ uid: 'uid-finance-2' });
    fakeDb.seed('users/uid-finance-2', {
      uid: 'uid-finance-2',
      role: 'finance',
      shopId: 'shop-canary-1',
      status: 'active',
    });
    fakeDb.seed('shops/shop-canary-1/insights/ins-2', {
      title: 'Suspicious debit',
      status: 'pending_approval',
      isRead: false,
    });

    const res = await POST(
      makeRequest(
        makeActionBody('shop-canary-1', {
          insightId: 'ins-2',
          decision: 'reject',
          decisionNotes: 'Duplicate request',
        }),
        'Bearer valid-finance-token'
      )
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.success, true);
    assert.equal(body.status, 'rejected');

    // No ledger entry must be written on rejection
    const ledgerEntries = fakeDb.getByPrefix('shops/shop-canary-1/ledger/');
    assert.equal(ledgerEntries.length, 0);

    // Insight document must be preserved with rejected status
    const insightSnap = await fakeDb.collection('shops').doc('shop-canary-1').collection('insights').doc('ins-2').get();
    assert.equal(insightSnap.exists, true);
    assert.equal(insightSnap.data()?.status, 'rejected');
    assert.equal(insightSnap.data()?.decision_notes, 'Duplicate request');
  });
});
