/**
 * DukaanMitra-OS Repository Hygiene Validator
 * Fails when any git-tracked file at the repository root or apps/mitra-os-web root
 * matches ad-hoc mutation/check script patterns.
 * Legitimate automation inside scripts/ and apps/mitra-os-web/scripts/ is allowed.
 */
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');

const MONITORED_ROOTS = ['', 'apps/mitra-os-web'];

const DISALLOWED_ROOT_SCRIPT_PATTERNS = [
  /^patch(?:[._-].*)?\.(?:[cm]?js|ts|tsx|py|sh)$/i,
  /^patch\d+\.(?:[cm]?js|ts|tsx|py|sh)$/i,
  /^fix(?:[._-].*)?\.(?:[cm]?js|ts|tsx|py|sh)$/i,
  /^revert\.ts$/i,
  /^restore.*\.ts$/i,
  /^check_site.*\.js$/i,
  /^check_errors.*\.js$/i,
  /^clean_layout\.cjs$/i,
  /^replace\.cjs$/i,
  /^screenshot\.js$/i,
  /^enhance-.*\.ts$/i,
  /^rewrite-ui\.ts$/i,
  /^rewire\.ts$/i,
  /^server-rewrite\.js$/i,
  /^server_add\..+$/i,
  /^strip-ai\.ts$/i,
  /^compact-workspace\.ts$/i,
  /^update-.*\.ts$/i,
];

function normalizeRepoPath(filePath) {
  return String(filePath || '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .trim();
}

function isDisallowedRootScript(filePath, monitoredRoots = MONITORED_ROOTS) {
  const normalized = normalizeRepoPath(filePath);
  if (!normalized) {
    return false;
  }

  for (const root of monitoredRoots) {
    const cleanRoot = normalizeRepoPath(root).replace(/\/+$/, '');
    let candidateName = null;

    if (cleanRoot === '') {
      if (!normalized.includes('/')) {
        candidateName = normalized;
      }
    } else if (normalized.startsWith(`${cleanRoot}/`)) {
      const rest = normalized.slice(cleanRoot.length + 1);
      if (!rest.includes('/')) {
        candidateName = rest;
      }
    }

    if (candidateName) {
      if (DISALLOWED_ROOT_SCRIPT_PATTERNS.some((pattern) => pattern.test(candidateName))) {
        return true;
      }
    }
  }

  return false;
}

function findHygieneViolations(trackedFiles, monitoredRoots = MONITORED_ROOTS) {
  const violations = [];
  for (const filePath of trackedFiles) {
    const normalized = normalizeRepoPath(filePath);
    if (isDisallowedRootScript(normalized, monitoredRoots)) {
      violations.push(normalized);
    }
  }
  return violations;
}

function getTrackedFiles(cwd = ROOT_DIR) {
  const output = execFileSync('git', ['ls-files'], {
    cwd,
    encoding: 'utf8',
  });
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((filePath) => Boolean(filePath) && fs.existsSync(path.join(cwd, filePath)));
}

function validateRepoHygiene({ cwd = ROOT_DIR, trackedFiles = null, monitoredRoots = MONITORED_ROOTS } = {}) {
  const files = trackedFiles ?? getTrackedFiles(cwd);
  const violations = findHygieneViolations(files, monitoredRoots);
  return {
    ok: violations.length === 0,
    checkedCount: files.length,
    violations,
  };
}

if (require.main === module) {
  console.log('=== DukaanMitra-OS Repository Hygiene Validator ===\n');
  const result = validateRepoHygiene();

  if (!result.ok) {
    console.error(`[FAIL] Found ${result.violations.length} disallowed ad-hoc root script(s):`);
    for (const violation of result.violations) {
      console.error(`  - ${violation}`);
    }
    console.error('\nMove legitimate automation into scripts/ or remove one-off patch/check scripts.');
    process.exit(1);
  }

  console.log(`[PASS] Checked ${result.checkedCount} tracked files across monitored roots (${MONITORED_ROOTS.map((r) => r || '<repo-root>').join(', ')}).`);
  console.log('No disallowed ad-hoc root scripts found.');
  process.exit(0);
}

module.exports = {
  MONITORED_ROOTS,
  DISALLOWED_ROOT_SCRIPT_PATTERNS,
  normalizeRepoPath,
  isDisallowedRootScript,
  findHygieneViolations,
  getTrackedFiles,
  validateRepoHygiene,
};
