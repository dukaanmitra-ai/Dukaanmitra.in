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
const customClaimsCalls: Array<{ uid: string; claims: Record<string, unknown> }> = [];
const revokedUids: string[] = [];

let verifyIdTokenImpl: (
  token: string,
  checkRevoked?: boolean
) => Promise<Record<string, unknown> & { uid: string }> = async () => {
  throw new Error('auth/invalid-id-token');
};

const harness = {
  adminDb: fakeDb,
  adminAuth: {
    verifyIdToken: async (token: string, checkRevoked?: boolean) => {
      verifyCalls.push({ token, checkRevoked });
      return verifyIdTokenImpl(token, checkRevoked);
    },
    setCustomUserClaims: async (uid: string, claims: Record<string, unknown>) => {
      customClaimsCalls.push({ uid, claims });
    },
    revokeRefreshTokens: async (uid: string) => {
      revokedUids.push(uid);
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
const { executeAction } = await import('../src/lib/services/action-engine.ts');
const { AuthService } = await import('../src/lib/modules/auth/services/auth-service.ts');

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

describe('POST /api/execute-action & Five-Tier RBAC Security', () => {
  beforeEach(() => {
    fakeDb.reset();
    verifyCalls.length = 0;
    customClaimsCalls.length = 0;
    revokedUids.length = 0;
    verifyIdTokenImpl = async () => {
      throw new Error('auth/invalid-id-token');
    };

    fakeDb.seed('shops/shop-canary-1', { status: 'active', owner_id: 'uid-client-1' });
    fakeDb.seed('shops/shop-other-2', { status: 'active', owner_id: 'uid-client-2' });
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

  it('rejects token issued before users/{uid}.sessionRevokedAt (HTTP 401)', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    verifyIdTokenImpl = async () => ({
      uid: 'uid-revoked-session',
      role: 'client',
      tenantIds: ['shop-canary-1'],
      auth_time: nowSec - 300,
    });
    fakeDb.seed('users/uid-revoked-session', {
      uid: 'uid-revoked-session',
      role: 'client',
      shopId: 'shop-canary-1',
      status: 'active',
      sessionRevokedAt: nowSec - 10,
    });

    const res = await POST(makeRequest(makeActionBody('shop-canary-1'), 'Bearer stale-token'));
    assert.equal(res.status, 401);
    assert.equal(fakeDb.getByPrefix('shops/shop-canary-1/ledger/').length, 0);
  });

  it('rejects authenticated user with missing Firestore profile (HTTP 403)', async () => {
    verifyIdTokenImpl = async () => ({ uid: 'uid-missing-profile', role: 'client', tenantIds: ['shop-canary-1'] });

    const res = await POST(makeRequest(makeActionBody('shop-canary-1'), 'Bearer valid-token'));
    assert.equal(res.status, 403);
    assert.equal(fakeDb.getByPrefix('shops/shop-canary-1/ledger/').length, 0);
  });

  it('rejects authenticated user with inactive profile (HTTP 403)', async () => {
    verifyIdTokenImpl = async () => ({ uid: 'uid-suspended', role: 'client', tenantIds: ['shop-canary-1'] });
    fakeDb.seed('users/uid-suspended', {
      uid: 'uid-suspended',
      role: 'client',
      shopId: 'shop-canary-1',
      status: 'suspended',
    });

    const res = await POST(makeRequest(makeActionBody('shop-canary-1'), 'Bearer valid-token'));
    assert.equal(res.status, 403);
    assert.equal(fakeDb.getByPrefix('shops/shop-canary-1/ledger/').length, 0);
  });

  it('rejects disallowed roles (sales_rep, delivery_lead, system, legacy owner/staff/franchise_admin) for ADD_LEDGER_ENTRY (HTTP 403)', async () => {
    for (const role of ['sales_rep', 'delivery_lead', 'system', 'owner', 'staff', 'franchise_admin', '', undefined]) {
      const uid = `uid-role-${String(role)}`;
      verifyIdTokenImpl = async () => ({ uid, role, tenantIds: ['shop-canary-1'] });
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

  it('rejects active client targeting another shop even with spoofed actor in body (HTTP 403)', async () => {
    verifyIdTokenImpl = async () => ({ uid: 'uid-client-1', role: 'client', tenantIds: ['shop-canary-1'] });
    fakeDb.seed('users/uid-client-1', {
      uid: 'uid-client-1',
      role: 'client',
      shopId: 'shop-canary-1',
      status: 'active',
    });

    const res = await POST(
      makeRequest(
        makeActionBody('shop-other-2', {
          actor: { id: 'spoof', role: 'super_admin', shopId: 'shop-other-2' },
        }),
        'Bearer valid-client-token'
      )
    );

    assert.equal(res.status, 403);
    assert.equal(fakeDb.getByPrefix('shops/shop-other-2/ledger/').length, 0);
  });

  it('allows verified client for their own shop and ignores spoofed actor in body (HTTP 200)', async () => {
    verifyIdTokenImpl = async () => ({ uid: 'uid-client-1', role: 'client', tenantIds: ['shop-canary-1'] });
    fakeDb.seed('users/uid-client-1', {
      uid: 'uid-client-1',
      role: 'client',
      shopId: 'shop-canary-1',
      status: 'active',
    });

    const res = await POST(
      makeRequest(
        makeActionBody('shop-canary-1', {
          actor: { id: 'spoofed-id', role: 'super_admin', shopId: 'other-shop' },
        }),
        'Bearer valid-client-token'
      )
    );

    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.success, true);

    const ledgerEntries = fakeDb.getByPrefix('shops/shop-canary-1/ledger/');
    assert.equal(ledgerEntries.length, 1);
    assert.equal(ledgerEntries[0].data.actorId, 'uid-client-1');
    assert.equal(ledgerEntries[0].data.shop_id, 'shop-canary-1');

    const auditLogs = fakeDb.getByPrefix('auditLogs/');
    assert.equal(auditLogs.length, 1);
    assert.equal(auditLogs[0].data.actorId, 'uid-client-1');
    assert.equal(auditLogs[0].data.actorRole, 'client');
  });

  it('allows verified finance user for assigned shop via tenantIds claim and blocks unassigned shop', async () => {
    verifyIdTokenImpl = async () => ({ uid: 'uid-finance-1', role: 'finance', tenantIds: ['shop-canary-1'] });
    fakeDb.seed('users/uid-finance-1', {
      uid: 'uid-finance-1',
      role: 'finance',
      tenantIds: ['shop-canary-1'],
      status: 'active',
    });

    const okRes = await POST(makeRequest(makeActionBody('shop-canary-1'), 'Bearer valid-finance-token'));
    assert.equal(okRes.status, 200);
    assert.equal(fakeDb.getByPrefix('shops/shop-canary-1/ledger/').length, 1);

    const deniedRes = await POST(makeRequest(makeActionBody('shop-other-2'), 'Bearer valid-finance-token'));
    assert.equal(deniedRes.status, 403);
    assert.equal(fakeDb.getByPrefix('shops/shop-other-2/ledger/').length, 0);
  });

  it('allows active super_admin across shops (HTTP 200)', async () => {
    verifyIdTokenImpl = async () => ({ uid: 'uid-super-admin', role: 'super_admin' });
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

  it('ActionEngine always queues approval proposals for system callers and never writes directly to ledger', async () => {
    const result = await executeAction(
      makeActionBody('shop-canary-1').action,
      { id: 'system', role: 'system', shopId: 'shop-canary-1' }
    );
    assert.equal(result.success, true);
    assert.equal(result.queued, true);
    assert.equal(fakeDb.getByPrefix('shops/shop-canary-1/ledger/').length, 0);
    assert.equal(fakeDb.getByPrefix('shops/shop-canary-1/insights/').length, 1);
  });

  it('AuthService.provisionUserClaims enforces super_admin, 1000-byte limit, refresh token revocation, and Firestore mirror', async () => {
    await assert.rejects(
      () =>
        AuthService.provisionUserClaims(
          { id: 'uid-client-1', role: 'client' },
          'uid-target',
          { role: 'finance', tenantIds: ['shop-canary-1'] }
        ),
      /SuperAdmin path required/
    );

    const manyTenants = Array.from({ length: 40 }, (_, i) => `shop-tenant-${i}-very-long-identifier`);
    const provisioned = await AuthService.provisionUserClaims(
      { id: 'uid-super-admin', role: 'super_admin' },
      'uid-target',
      { role: 'delivery_lead', tenantIds: manyTenants, territoryIds: ['north-1'] }
    );

    assert.equal(customClaimsCalls.length, 1);
    assert.equal(revokedUids.length, 1);
    assert.equal(revokedUids[0], 'uid-target');
    assert.equal(provisioned.claims.role, 'delivery_lead');
    assert.equal(provisioned.claims.tenantLookupRequired, true);
    assert.ok(Buffer.byteLength(JSON.stringify(provisioned.claims), 'utf8') <= 1000);

    const mirrored = await fakeDb.collection('users').doc('uid-target').get();
    assert.equal(mirrored.exists, true);
    assert.equal(mirrored.data()?.role, 'delivery_lead');
    assert.equal(mirrored.data()?.sessionRevokedAt, provisioned.sessionRevokedAt);
  });
});
