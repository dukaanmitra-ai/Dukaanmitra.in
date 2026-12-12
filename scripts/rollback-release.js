#!/usr/bin/env node
/**
 * DukaanMitra Automated Release Rollback Script
 *
 * Reverts Cloud Run traffic splits in asia-south1 back to the previous verified
 * revisions and re-aliases Vercel production domains back to the previous
 * verified deployments when post-deploy smoke tests fail.
 */

const { execFileSync } = require('child_process');

function defaultExecutor(command, args) {
  return execFileSync(command, args, { encoding: 'utf8', stdio: 'pipe' });
}

function rollbackRelease(config = {}, options = {}) {
  const {
    region = process.env.GCP_REGION || 'asia-south1',
    cloudRunRevisions = {
      'dukaanmitra-core-engine': process.env.PREV_CORE_ENGINE_REVISION || '',
      'dukaanmitra-ai-services': process.env.PREV_AI_SERVICES_REVISION || '',
      'dukaanmitra-whatsapp-gateway': process.env.PREV_WHATSAPP_GATEWAY_REVISION || '',
    },
    vercelAliases = [
      {
        name: 'mitra-os-web',
        previousUrl: process.env.PREV_MITRA_OS_VERCEL_URL || '',
        domain: process.env.MITRA_OS_PROD_DOMAIN || 'dukaanmitra.in',
      },
      {
        name: 'dukaan-in-next',
        previousUrl: process.env.PREV_DUKAAN_IN_VERCEL_URL || '',
        domain: process.env.DUKAAN_IN_PROD_DOMAIN || 'app.dukaanmitra.in',
      },
    ],
    vercelToken = process.env.VERCEL_TOKEN || '',
    vercelScope = process.env.VERCEL_ORG_ID || '',
  } = config;

  const {
    executor = defaultExecutor,
    dryRun = process.argv.includes('--dry-run'),
    logger = console,
  } = options;

  const executedCommands = [];
  const errors = [];

  logger.log('=== Initiating Automated Release Rollback ===');

  // 1. Roll back Cloud Run traffic splits to previous verified revisions
  for (const [service, revision] of Object.entries(cloudRunRevisions)) {
    if (!revision) {
      logger.warn(`[ROLLBACK SKIP] No previous Cloud Run revision recorded for ${service}`);
      continue;
    }
    const args = [
      'run',
      'services',
      'update-traffic',
      service,
      `--region=${region}`,
      `--to-revisions=${revision}=100`,
      '--quiet',
    ];
    executedCommands.push({ command: 'gcloud', args });
    if (dryRun) {
      logger.log(`[DRY-RUN] gcloud ${args.join(' ')}`);
      continue;
    }
    try {
      executor('gcloud', args);
      logger.log(`[ROLLBACK OK] Cloud Run ${service} -> ${revision} (100% traffic in ${region})`);
    } catch (err) {
      logger.error(`[ROLLBACK FAIL] Cloud Run ${service}: ${err.message}`);
      errors.push({ target: service, error: err.message });
    }
  }

  // 2. Re-alias Vercel production domains to previous verified deployments
  for (const entry of vercelAliases) {
    if (!entry.previousUrl || !entry.domain) {
      logger.warn(`[ROLLBACK SKIP] No previous Vercel deployment recorded for ${entry.name}`);
      continue;
    }
    const args = ['alias', 'set', entry.previousUrl, entry.domain];
    if (vercelToken) args.push('--token', vercelToken);
    if (vercelScope) args.push('--scope', vercelScope);
    executedCommands.push({ command: 'vercel', args });
    if (dryRun) {
      logger.log(`[DRY-RUN] vercel ${args.join(' ')}`);
      continue;
    }
    try {
      executor('vercel', args);
      logger.log(`[ROLLBACK OK] Vercel ${entry.name}: ${entry.domain} -> ${entry.previousUrl}`);
    } catch (err) {
      logger.error(`[ROLLBACK FAIL] Vercel ${entry.name}: ${err.message}`);
      errors.push({ target: entry.name, error: err.message });
    }
  }

  return {
    ok: errors.length === 0,
    executedCommands,
    errors,
  };
}

if (require.main === module) {
  const result = rollbackRelease();
  if (!result.ok) {
    console.error(`\n❌ Rollback completed with ${result.errors.length} error(s).`);
    process.exit(1);
  }
  console.log(`\n✅ Automated rollback completed (${result.executedCommands.length} action(s)).`);
  process.exit(0);
}

module.exports = { rollbackRelease };
