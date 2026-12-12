#!/usr/bin/env node
/**
 * Automated Playwright + axe-core accessibility check across all 14 views of
 * apps/stitch-site/index.html (dukaanmitra.in).
 *
 * Verifies zero critical `select-name`, `label`, and `button-name` violations
 * across all 14 tabs and confirms clicking visible <label> elements focuses
 * their associated controls.
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');
const siteDir = path.join(repoRoot, 'apps', 'stitch-site');
const require = createRequire(path.join(siteDir, 'package.json'));

const { chromium } = require('playwright');
const AxeBuilder = require('@axe-core/playwright').default;

const VIEWS = [
  'founder',
  'pipeline',
  'projects',
  'proposal',
  'approvals',
  'invoices',
  'portal',
  'audit',
  'intake',
  'pos',
  'consumer',
  'desktop',
  'n8n',
  'auth',
];

const CRITICAL_RULES = ['select-name', 'label', 'button-name'];

function startStaticServer(rootDir) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const reqPath = (req.url || '/').split('?')[0];
      const filePath = path.join(rootDir, reqPath === '/' ? 'index.html' : reqPath);
      if (!filePath.startsWith(rootDir) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      const contentType =
        ext === '.html' ? 'text/html; charset=utf-8' :
        ext === '.js' ? 'application/javascript; charset=utf-8' :
        ext === '.css' ? 'text/css; charset=utf-8' :
        ext === '.json' ? 'application/json; charset=utf-8' :
        'application/octet-stream';
      res.writeHead(200, { 'Content-Type': contentType });
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({ server, url: `http://127.0.0.1:${address.port}` });
    });
  });
}

async function run() {
  const { server, url } = await startStaticServer(siteDir);
  const launchOpts = { headless: true, args: ['--no-sandbox'] };
  if (fs.existsSync('/usr/bin/google-chrome')) {
    launchOpts.executablePath = '/usr/bin/google-chrome';
  }

  let browser;
  const failures = [];
  const screenshotDir = process.env.A11Y_SCREENSHOT_DIR || '';

  try {
    browser = await chromium.launch(launchOpts);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();

    await page.goto(url, { waitUntil: 'domcontentloaded' });

    for (const view of VIEWS) {
      await page.evaluate((tabId) => {
        /* global state, render */
        state.stitchSlug = null;
        state.active = tabId;
        render();
      }, view);

      const results = await new AxeBuilder({ page })
        .withRules(CRITICAL_RULES)
        .analyze();

      if (results.violations.length > 0) {
        failures.push({
          view,
          violations: results.violations.map((v) => ({
            id: v.id,
            impact: v.impact,
            nodes: v.nodes.map((n) => n.html),
          })),
        });
      }

      if (screenshotDir && (view === 'proposal' || view === 'intake')) {
        await page.screenshot({ path: path.join(screenshotDir, `dukaanmitra-${view}.png`) });
      }
    }

    // Verify clicking visible <label> focuses its associated control
    await page.evaluate(() => {
      /* global state, render */
      state.active = 'intake';
      render();
    });
    await page.click('label[for="lm"]');
    const focusedId = await page.evaluate(() => document.activeElement?.id || '');
    if (focusedId !== 'lm') {
      failures.push({
        view: 'intake',
        violations: [{ id: 'label-click-focus', impact: 'critical', nodes: [`Expected #lm focus, got #${focusedId}`] }],
      });
    }

    if (failures.length > 0) {
      console.error('Accessibility check FAILED:');
      console.error(JSON.stringify(failures, null, 2));
      process.exitCode = 1;
      return;
    }

    console.log(`[PASS] Verified 0 select-name, label, and button-name violations across all ${VIEWS.length} views of dukaanmitra.in.`);
  } finally {
    if (browser) await browser.close();
    server.close();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
