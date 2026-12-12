#!/usr/bin/env node
/**
 * DukaanMitra Automated Post-Deploy Smoke Test Runner
 *
 * Verifies Cloud Run backend health endpoints (/api/v1/health, /api/health, /health)
 * and Vercel web routes before traffic shifts or production promotion.
 *
 * Usage (env vars or CLI):
 *   CORE_ENGINE_URL=https://... \
 *   AI_SERVICES_URL=https://... \
 *   WHATSAPP_GATEWAY_URL=https://... \
 *   MITRA_OS_WEB_URL=https://... \
 *   DUKAAN_IN_NEXT_URL=https://... \
 *   node scripts/smoke-test.js
 */

const http = require('http');
const https = require('https');

function joinUrl(base, route) {
  return `${base.replace(/\/+$/, '')}${route.startsWith('/') ? route : `/${route}`}`;
}

function fetchOnce(urlStr, { timeoutMs = 10000, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const client = parsed.protocol === 'https:' ? https : http;
    const req = client.request(
      {
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
        path: `${parsed.pathname}${parsed.search}`,
        method: 'GET',
        headers: {
          'User-Agent': 'DukaanMitra-SmokeTest/1.0',
          ...headers,
        },
        timeout: timeoutMs,
      },
      (res) => {
        let body = '';
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => {
          resolve({ statusCode: res.statusCode || 0, body, headers: res.headers });
        });
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error(`Request timed out after ${timeoutMs}ms`));
    });
    req.on('error', reject);
    req.end();
  });
}

function isHealthyJson(body, expectedCheck) {
  if (!expectedCheck) return true;
  try {
    const data = JSON.parse(body);
    return expectedCheck(data);
  } catch {
    return false;
  }
}

async function checkEndpoint(target, options = {}) {
  const {
    retries = Number(process.env.SMOKE_TEST_RETRIES || 3),
    retryDelayMs = Number(process.env.SMOKE_TEST_RETRY_DELAY_MS || 2000),
    timeoutMs = Number(process.env.SMOKE_TEST_TIMEOUT_MS || 10000),
    logger = console,
  } = options;

  let lastError = null;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const headers = {};
      if (target.bearerToken) {
        headers.Authorization = `Bearer ${target.bearerToken}`;
      }
      const res = await fetchOnce(target.url, { timeoutMs, headers });
      const statusOk = res.statusCode >= 200 && res.statusCode < 300;
      const bodyOk = target.validateBody ? isHealthyJson(res.body, target.validateBody) : true;

      if (statusOk && bodyOk) {
        logger.log(`[SMOKE PASS] ${target.name} (${target.url}) -> HTTP ${res.statusCode}`);
        return { name: target.name, url: target.url, ok: true, statusCode: res.statusCode };
      }

      lastError = new Error(
        `Unexpected response from ${target.url}: HTTP ${res.statusCode} (bodyValid=${bodyOk})`
      );
    } catch (err) {
      lastError = err;
    }

    if (attempt < retries) {
      logger.warn(
        `[SMOKE RETRY ${attempt}/${retries}] ${target.name} (${target.url}): ${lastError.message}`
      );
      await new Promise((r) => setTimeout(r, retryDelayMs));
    }
  }

  logger.error(`[SMOKE FAIL] ${target.name} (${target.url}): ${lastError.message}`);
  return { name: target.name, url: target.url, ok: false, error: lastError.message };
}

function buildTargetsFromEnv(env = process.env) {
  const targets = [];
  const gcpToken = env.GCP_ID_TOKEN || '';

  if (env.CORE_ENGINE_URL) {
    targets.push({
      name: 'core-engine (/api/v1/health)',
      url: joinUrl(env.CORE_ENGINE_URL, '/api/v1/health'),
      bearerToken: gcpToken,
      validateBody: (d) => d && d.status === 'ok',
    });
  }

  if (env.AI_SERVICES_URL) {
    targets.push({
      name: 'ai-services (/api/health)',
      url: joinUrl(env.AI_SERVICES_URL, '/api/health'),
      bearerToken: gcpToken,
      validateBody: (d) => d && d.ok === true,
    });
  }

  if (env.WHATSAPP_GATEWAY_URL) {
    targets.push({
      name: 'whatsapp-gateway (/health)',
      url: joinUrl(env.WHATSAPP_GATEWAY_URL, '/health'),
      bearerToken: gcpToken,
      validateBody: (d) => d && (d.status === 'online' || d.status === 'ok'),
    });
  }

  if (env.MITRA_OS_WEB_URL) {
    targets.push({
      name: 'mitra-os-web (/)',
      url: joinUrl(env.MITRA_OS_WEB_URL, '/'),
    });
  }

  if (env.DUKAAN_IN_NEXT_URL) {
    targets.push({
      name: 'dukaan-in-next (/)',
      url: joinUrl(env.DUKAAN_IN_NEXT_URL, '/'),
    });
  }

  return targets;
}

async function runSmokeTests(targets, options = {}) {
  if (!targets || targets.length === 0) {
    throw new Error('No smoke test targets configured. Set *_URL environment variables.');
  }
  const results = [];
  for (const target of targets) {
    results.push(await checkEndpoint(target, options));
  }
  const failed = results.filter((r) => !r.ok);
  return { ok: failed.length === 0, results, failed };
}

if (require.main === module) {
  const targets = buildTargetsFromEnv(process.env);
  runSmokeTests(targets)
    .then((summary) => {
      if (!summary.ok) {
        console.error(
          `\n❌ Smoke tests FAILED (${summary.failed.length}/${summary.results.length} failed).`
        );
        process.exit(1);
      }
      console.log(`\n✅ All ${summary.results.length} smoke tests PASSED.`);
      process.exit(0);
    })
    .catch((err) => {
      console.error(`\n❌ Smoke test runner error: ${err.message}`);
      process.exit(1);
    });
}

module.exports = { runSmokeTests, buildTargetsFromEnv, checkEndpoint };
