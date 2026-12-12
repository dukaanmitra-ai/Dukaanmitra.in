#!/usr/bin/env node
/**
 * Release Pipeline Smoke-Test & Automated Rollback Verification Suite
 *
 * Spins up local HTTP mock servers representing Cloud Run services and Vercel
 * web deployments to verify:
 *   1. Healthy endpoints pass smoke tests without triggering rollback.
 *   2. A failing health endpoint fails smoke tests and automatically triggers
 *      rollback of Cloud Run traffic splits (asia-south1) and Vercel aliases.
 */

const assert = require('assert');
const http = require('http');
const { runSmokeTests, buildTargetsFromEnv } = require('./smoke-test');
const { rollbackRelease } = require('./rollback-release');

function startMockServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, url: `http://127.0.0.1:${port}` });
    });
  });
}

async function runTests() {
  let coreHealthy = true;
  let aiHealthy = true;

  const core = await startMockServer((req, res) => {
    if (req.url === '/api/v1/health' && coreHealthy) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', timestamp: new Date().toISOString() }));
      return;
    }
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'unhealthy' }));
  });

  const ai = await startMockServer((req, res) => {
    if (req.url === '/api/health' && aiHealthy) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, service: 'dukaanmitra' }));
      return;
    }
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false }));
  });

  const wa = await startMockServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'online', gateway: 'DukaanMitra OpenWA Gateway' }));
      return;
    }
    res.writeHead(404).end();
  });

  const web = await startMockServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<!doctype html><html><body>DukaanMitra</body></html>');
  });

  try {
    const env = {
      CORE_ENGINE_URL: core.url,
      AI_SERVICES_URL: ai.url,
      WHATSAPP_GATEWAY_URL: wa.url,
      MITRA_OS_WEB_URL: web.url,
      DUKAAN_IN_NEXT_URL: web.url,
    };

    const targets = buildTargetsFromEnv(env);
    assert.strictEqual(targets.length, 5, 'Expected 5 smoke test targets');

    // Scenario 1: All endpoints healthy -> smoke tests pass, no rollback needed
    const healthySummary = await runSmokeTests(targets, { retries: 1, retryDelayMs: 10 });
    assert.strictEqual(healthySummary.ok, true, 'Healthy endpoints should pass smoke tests');
    console.log('[TEST PASS] Scenario 1: Healthy release passes all 5 smoke checks');

    // Scenario 2: Simulated failing health endpoint -> smoke tests fail -> automated rollback restores revisions
    coreHealthy = false;
    const failedSummary = await runSmokeTests(targets, { retries: 2, retryDelayMs: 10 });
    assert.strictEqual(failedSummary.ok, false, 'Unhealthy core-engine should fail smoke tests');
    assert.strictEqual(failedSummary.failed.length, 1);
    assert.ok(failedSummary.failed[0].name.includes('core-engine'));

    const recordedCalls = [];
    const rollbackResult = rollbackRelease(
      {
        region: 'asia-south1',
        cloudRunRevisions: {
          'dukaanmitra-core-engine': 'dukaanmitra-core-engine-00041-abc',
          'dukaanmitra-ai-services': 'dukaanmitra-ai-services-00018-def',
          'dukaanmitra-whatsapp-gateway': 'dukaanmitra-whatsapp-gateway-00009-ghi',
        },
        vercelAliases: [
          {
            name: 'mitra-os-web',
            previousUrl: 'https://mitra-os-prev.vercel.app',
            domain: 'dukaanmitra.in',
          },
          {
            name: 'dukaan-in-next',
            previousUrl: 'https://dukaan-in-prev.vercel.app',
            domain: 'app.dukaanmitra.in',
          },
        ],
        vercelToken: 'test-token',
      },
      {
        executor: (cmd, args) => {
          recordedCalls.push({ cmd, args });
          return 'ok';
        },
      }
    );

    assert.strictEqual(rollbackResult.ok, true, 'Automated rollback should succeed');
    assert.strictEqual(recordedCalls.length, 5, 'Expected 3 Cloud Run + 2 Vercel rollback calls');

    const gcloudCalls = recordedCalls.filter((c) => c.cmd === 'gcloud');
    assert.strictEqual(gcloudCalls.length, 3);
    assert.ok(
      gcloudCalls.every((c) => c.args.includes('--region=asia-south1')),
      'All Cloud Run rollbacks must target asia-south1'
    );
    assert.ok(
      gcloudCalls[0].args.includes('--to-revisions=dukaanmitra-core-engine-00041-abc=100'),
      'core-engine must revert to previous revision'
    );

    const vercelCalls = recordedCalls.filter((c) => c.cmd === 'vercel');
    assert.strictEqual(vercelCalls.length, 2);
    assert.deepStrictEqual(vercelCalls[0].args.slice(0, 4), [
      'alias',
      'set',
      'https://mitra-os-prev.vercel.app',
      'dukaanmitra.in',
    ]);
    assert.deepStrictEqual(vercelCalls[1].args.slice(0, 4), [
      'alias',
      'set',
      'https://dukaan-in-prev.vercel.app',
      'app.dukaanmitra.in',
    ]);

    console.log(
      '[TEST PASS] Scenario 2: Failing /api/v1/health triggers automated Cloud Run + Vercel rollback'
    );
  } finally {
    core.server.close();
    ai.server.close();
    wa.server.close();
    web.server.close();
  }
}

runTests().catch((err) => {
  console.error('❌ Release pipeline test failed:', err);
  process.exit(1);
});
