import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import { createCoreApp } from '../src/index';
import {
  EXPECTED_FIREBASE_PROJECT_ID,
  signRbacToken,
  verifyFirebaseRbacToken,
} from '../src/api/middleware/auth.middleware';
import { EventStore } from '../src/core/events/event-store';
import { EventRouter } from '../src/core/events/event-router';
import { EventSource, EventStatus, EventType } from '../src/core/events/types';
import { PersistentSessionStore } from '../../whatsapp-gateway/src/session-store';

async function requestJson(
  baseUrl: string,
  method: string,
  urlPath: string,
  options: { headers?: Record<string, string>; body?: any } = {}
): Promise<{ status: number; body: any }> {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

async function runTests() {
  console.log('🧪 Starting Canonical Ledger Hub Verification Suite...\n');

  // 1. Verify Firebase mvp1-aafa3 project binding and 5-tier RBAC token verification
  console.log('1️⃣ Testing Firebase project mvp1-aafa3 binding & 5-tier RBAC claims...');
  const financeToken = signRbacToken({
    sub: 'uid_finance_1',
    email: 'finance@dukaanmitra.in',
    role: 'finance',
  });
  const clientToken = signRbacToken({
    sub: 'uid_client_1',
    email: 'merchant@sharmakirana.in',
    role: 'client',
    storeId: 'store_sharma',
  });
  const wrongProjectToken = signRbacToken({
    sub: 'uid_legacy',
    email: 'legacy@amit-ahi.in',
    role: 'super_admin',
    aud: 'amit-ahi',
    iss: 'https://securetoken.google.com/amit-ahi',
  });

  const verifiedFinance = await verifyFirebaseRbacToken(financeToken);
  assert.strictEqual(verifiedFinance.projectId, EXPECTED_FIREBASE_PROJECT_ID);
  assert.strictEqual(verifiedFinance.role, 'finance');

  let rejectedWrongProject = false;
  try {
    await verifyFirebaseRbacToken(wrongProjectToken);
  } catch (err: any) {
    rejectedWrongProject = String(err.message).includes('mvp1-aafa3');
  }
  assert.strictEqual(rejectedWrongProject, true, 'Tokens from amit-ahi must be rejected');
  console.log('   ✓ Verified mvp1-aafa3 token accepted and amit-ahi token rejected');

  // 2. Start core-engine app on ephemeral port (using memory DB/queue for isolated unit test)
  process.env.DB_MODE = 'memory';
  const runtime = createCoreApp({ queueMode: 'memory' });
  const server = await new Promise<http.Server>((resolve) => {
    const s = runtime.app.listen(0, () => resolve(s));
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 3. Verify mounted /sync, /baazarsync, /integration routes require auth & RBAC
    console.log('\n2️⃣ Testing mounted /sync, /baazarsync, /integration routes under RBAC...');
    const unauthSync = await requestJson(baseUrl, 'POST', '/sync/run', { body: { limit: 10 } });
    assert.strictEqual(unauthSync.status, 401, '/sync/run must reject unauthenticated requests');

    const clientSync = await requestJson(baseUrl, 'POST', '/sync/run', {
      headers: { Authorization: `Bearer ${clientToken}` },
      body: { limit: 10 },
    });
    assert.strictEqual(clientSync.status, 403, '/sync/run must reject client role');

    const integrationNoKey = await requestJson(baseUrl, 'POST', '/integration/events', {
      headers: { Authorization: `Bearer ${financeToken}` },
      body: { type: EventType.KNOWLEDGE_CAPTURED, payload: { storeId: 'store_sharma', kind: 'faq', title: 'Hours', content: '9-9' } },
    });
    assert.strictEqual(integrationNoKey.status, 400, '/integration/events must require Idempotency-Key');

    const integrationOk = await requestJson(baseUrl, 'POST', '/integration/events', {
      headers: {
        Authorization: `Bearer ${financeToken}`,
        'Idempotency-Key': 'int_evt_001',
      },
      body: {
        type: EventType.KNOWLEDGE_CAPTURED,
        source: EventSource.MITRA_OS,
        payload: { storeId: 'store_sharma', kind: 'faq', title: 'Hours', content: '9-9' },
      },
    });
    assert.strictEqual(integrationOk.status, 202, '/integration/events must accept authenticated idempotent event');
    console.log('   ✓ /sync and /integration routes mounted and enforcing RBAC + Idempotency-Key');

    // 4. Verify financial sign-off gate & durable approvals in canonical ledger
    console.log('\n3️⃣ Testing financial sign-off gate, durable approvals, and idempotency...');
    const clientDirectWrite = await requestJson(
      baseUrl,
      'POST',
      '/api/ledger/store_sharma/entries',
      {
        headers: {
          Authorization: `Bearer ${clientToken}`,
          'Idempotency-Key': 'led_client_blocked',
        },
        body: {
          customerPhone: '9876543210',
          customerName: 'Ramesh Singh',
          type: 'udhaar',
          amount: 500,
          items: '2kg Sugar',
          source: 'MITRA_OS',
        },
      }
    );
    assert.strictEqual(
      clientDirectWrite.status,
      403,
      'Client without super_admin/finance sign-off must be blocked from mutating ledger'
    );

    // Finance reviewer records durable approval with ledger mutation
    const approvalRes = await requestJson(
      baseUrl,
      'POST',
      '/api/ledger/store_sharma/approvals',
      {
        headers: {
          Authorization: `Bearer ${financeToken}`,
          'Idempotency-Key': 'apr_khata_001',
        },
        body: {
          actionType: 'KHATA_CORRECTION',
          title: 'Verify Ramesh Hinglish khata entry',
          description: 'Approved ₹1500 udhaar entry',
          outcome: 'APPROVED',
          ledgerMutation: {
            customerPhone: '9876543210',
            customerName: 'Ramesh Singh',
            type: 'udhaar',
            amount: 1500,
            items: 'Flour 10kg, Cooking Oil',
            source: 'MITRA_OS',
          },
        },
      }
    );
    assert.strictEqual(approvalRes.status, 201);
    assert.strictEqual(approvalRes.body.approval.reviewerId, 'uid_finance_1');
    assert.strictEqual(approvalRes.body.approval.reviewerRole, 'finance');
    assert.strictEqual(approvalRes.body.ledgerEntry.balanceAfter, 1500);
    const approvalId = approvalRes.body.approval.id;

    // Duplicate approval with same idempotency key must deduplicate
    const dupApprovalRes = await requestJson(
      baseUrl,
      'POST',
      '/api/ledger/store_sharma/approvals',
      {
        headers: {
          Authorization: `Bearer ${financeToken}`,
          'Idempotency-Key': 'apr_khata_001',
        },
        body: {
          actionType: 'KHATA_CORRECTION',
          title: 'Verify Ramesh Hinglish khata entry',
          outcome: 'APPROVED',
        },
      }
    );
    assert.strictEqual(dupApprovalRes.status, 200);
    assert.strictEqual(dupApprovalRes.body.deduplicated, true);
    assert.strictEqual(dupApprovalRes.body.approval.id, approvalId);

    // Client can now replay an Android offline mutation referencing the verified approvalId,
    // and replaying twice commits exactly once!
    const replayPayload = {
      mutations: [
        {
          idempotencyKey: 'android_offline_tx_001',
          customerPhone: '9876543210',
          customerName: 'Ramesh Singh',
          type: 'payment',
          amount: 500,
          items: 'Partial payment',
          source: 'ANDROID',
          approvalId,
        },
      ],
    };
    const replay1 = await requestJson(baseUrl, 'POST', '/api/ledger/store_sharma/replay', {
      headers: { Authorization: `Bearer ${clientToken}` },
      body: replayPayload,
    });
    assert.strictEqual(replay1.status, 200);
    assert.strictEqual(replay1.body.results[0].deduplicated, false);

    const replay2 = await requestJson(baseUrl, 'POST', '/api/ledger/store_sharma/replay', {
      headers: { Authorization: `Bearer ${clientToken}` },
      body: replayPayload,
    });
    assert.strictEqual(replay2.status, 200);
    assert.strictEqual(replay2.body.results[0].deduplicated, true);

    // Cross-surface read: client reads canonical snapshot and sees 1500 - 500 = 1000
    const snapshotRes = await requestJson(baseUrl, 'GET', '/api/ledger/store_sharma', {
      headers: { Authorization: `Bearer ${clientToken}` },
    });
    assert.strictEqual(snapshotRes.status, 200);
    assert.strictEqual(snapshotRes.body.store.totalUdhaar, 1000);
    assert.strictEqual(snapshotRes.body.approvals.length, 1);
    console.log('   ✓ Financial sign-off, durable approval, Android idempotent replay, and cross-surface balance (₹1000) verified');

    // 5. Automated parity checks across amit-ahi, mvp1-aafa3, and Consumer App Drizzle
    console.log('\n4️⃣ Testing automated cross-database parity checks...');
    const parityOk = await requestJson(baseUrl, 'POST', '/api/ledger/parity-check', {
      headers: { Authorization: `Bearer ${financeToken}` },
      body: {
        records: [
          { source: 'amit-ahi-firestore', storeId: 'store_sharma', customerPhone: '9876543210', balance: 1000 },
          { source: 'mvp1-aafa3-firestore', storeId: 'store_sharma', customerPhone: '9876543210', balance: 1000 },
          { source: 'consumer-app-drizzle', storeId: 'store_sharma', customerPhone: '9876543210', balance: 1000 },
        ],
      },
    });
    assert.strictEqual(parityOk.status, 200);
    assert.strictEqual(parityOk.body.isParityAchieved, true);
    assert.strictEqual(parityOk.body.matchedCount, 3);
    console.log('   ✓ Automated parity check passed across all 3 legacy data sources');

    // 6. Durable queue default & restart recovery verification
    console.log('\n5️⃣ Testing durable queue defaults & restart event recovery...');
    const durableRouter = new EventRouter(new EventStore(), 'redis://localhost:6379');
    assert.strictEqual(durableRouter.getQueueMode(), 'redis', 'Default EventRouter queue mode must be redis');
    await durableRouter.close();

    const sharedStore = new EventStore();
    await sharedStore.save({
      idempotencyKey: 'evt_inflight_1',
      type: EventType.APPROVAL_RECORDED,
      source: EventSource.MITRA_OS,
      payload: { approvalId: 'apr_1' },
      status: EventStatus.PENDING,
    });
    const restartedRouter = new EventRouter(sharedStore, 'memory', 'memory');
    let recoveredProcessed = 0;
    restartedRouter.getQueue('ledger_workflow')?.process(async () => {
      recoveredProcessed += 1;
    });
    const recoveredCount = await restartedRouter.recoverPendingEvents();
    await new Promise((r) => setTimeout(r, 50));
    assert.strictEqual(recoveredCount, 1);
    assert.strictEqual(recoveredProcessed, 1);
    await restartedRouter.close();
    console.log('   ✓ Durable Redis queue default and restart event recovery verified');

    // 7. WhatsApp gateway persistent session store across restart
    console.log('\n6️⃣ Testing whatsapp-gateway persistent session recovery across restarts...');
    const tmpFile = path.join(os.tmpdir(), `wa_sessions_test_${Date.now()}.json`);
    const storeBeforeRestart = new PersistentSessionStore({
      redisUrl: 'disabled',
      filePath: tmpFile,
    });
    await storeBeforeRestart.init();
    await storeBeforeRestart.set('store_sharma', {
      id: 'store_sharma',
      status: 'CONNECTED',
      phone: '919876543210',
      storeId: 'store_sharma',
    });
    await storeBeforeRestart.close();

    const storeAfterRestart = new PersistentSessionStore({
      redisUrl: 'disabled',
      filePath: tmpFile,
    });
    await storeAfterRestart.init();
    const restored = storeAfterRestart.get('store_sharma');
    assert(restored, 'Session must be restored after gateway restart');
    assert.strictEqual(restored.status, 'CONNECTED');
    assert.strictEqual(restored.phone, '919876543210');
    await storeAfterRestart.close();
    fs.rmSync(tmpFile, { force: true });
    console.log('   ✓ WhatsApp gateway session state persisted and restored across restart');

    console.log('\n🎉 ALL CANONICAL LEDGER HUB VERIFICATION TESTS PASSED!\n');
  } finally {
    await runtime.eventRouter.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

runTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('❌ Canonical Ledger Hub verification failed:', err);
    process.exit(1);
  });
