const test = require('node:test');
const assert = require('node:assert/strict');
const {
  isDisallowedRootScript,
  findHygieneViolations,
  validateRepoHygiene,
} = require('./validate-repo-hygiene');

test('allows legitimate scripts inside scripts/ and apps/mitra-os-web/scripts/', () => {
  const allowedFiles = [
    'scripts/validate-repo-hygiene.js',
    'scripts/validate-deployments.js',
    'scripts/validate-domain-routing.js',
    'scripts/patch_helper.js',
    'scripts/fix_something.ts',
    'apps/mitra-os-web/scripts/sync-seo.js',
    'apps/mitra-os-web/scripts/generate-sitemap.js',
    'apps/mitra-os-web/scripts/generate-llms.js',
    'apps/mitra-os-web/scripts/patch_data.cjs',
    'apps/mitra-os-web/scripts/fix_links.ts',
    'apps/mitra-os-web/App.tsx',
    'apps/mitra-os-web/index.tsx',
    'apps/mitra-os-web/server.ts',
    'apps/mitra-os-web/vite.config.ts',
    'apps/mitra-os-web/eslint.config.js',
    'package.json',
  ];

  const violations = findHygieneViolations(allowedFiles);
  assert.deepEqual(violations, []);
});

test('flags ad-hoc patch, fix, revert, restore, and check scripts at repo root', () => {
  const disallowedRootFiles = [
    'patch_checkout.cjs',
    'patch-app.ts',
    'patch.js',
    'patch2.js',
    'fix_server.ts',
    'fix-ui.ts',
    'revert.ts',
    'restore2.ts',
    'check_site.js',
    'check_site4.js',
    'check_errors.js',
    'check_errors_esm.js',
    'clean_layout.cjs',
    'replace.cjs',
    'screenshot.js',
  ];

  for (const file of disallowedRootFiles) {
    assert.equal(isDisallowedRootScript(file), true, `Expected ${file} to be flagged`);
  }
});

test('flags ad-hoc scripts at apps/mitra-os-web root', () => {
  const files = [
    'apps/mitra-os-web/App.tsx',
    'apps/mitra-os-web/scripts/sync-seo.js',
    'apps/mitra-os-web/patch_pricing.cjs',
    'apps/mitra-os-web/fix_landing_import.cjs',
    'apps/mitra-os-web/revert.ts',
    'apps/mitra-os-web/check_site2.js',
  ];

  const result = validateRepoHygiene({ trackedFiles: files });
  assert.equal(result.ok, false);
  assert.deepEqual(result.violations, [
    'apps/mitra-os-web/patch_pricing.cjs',
    'apps/mitra-os-web/fix_landing_import.cjs',
    'apps/mitra-os-web/revert.ts',
    'apps/mitra-os-web/check_site2.js',
  ]);
});

test('handles Windows-style backslashes in paths', () => {
  assert.equal(isDisallowedRootScript('apps\\mitra-os-web\\patch_checkout.cjs'), true);
  assert.equal(isDisallowedRootScript('apps\\mitra-os-web\\scripts\\sync-seo.js'), false);
});
