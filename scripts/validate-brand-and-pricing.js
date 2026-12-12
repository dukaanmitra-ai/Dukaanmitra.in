/**
 * DukaanMitra Brand, Retail Copy, and Pricing Parity Validator
 * Ensures consistent DukaanMitra branding, plain retail copy (no internal jargon),
 * and aligned ₹0 / ₹299 / ₹899 pricing tiers across apps/mitra-os-web and apps/dukaan-in-next.
 */
const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');

const BANNED_JARGON = [
  'Why Spatial Web?',
  "This isn't a retail product",
  'JanSunwai 2.0',
  'Mem0g Context',
  'ODIN Edge-AI',
  'Waiting for ingress signal.',
  'Munim Logic Gate',
  'Simulation Protocol Active',
  'Agent Swarm Routed',
  'v2.0 Hyper-ledger',
  'SuperAdmin & Engineering Bible',
];

const SCAN_TARGETS = [
  path.join(ROOT_DIR, 'apps', 'mitra-os-web', 'components'),
  path.join(ROOT_DIR, 'apps', 'mitra-os-web', 'App.tsx'),
  path.join(ROOT_DIR, 'apps', 'mitra-os-web', 'constants.ts'),
  path.join(ROOT_DIR, 'apps', 'dukaan-in-next', 'src'),
];

const CODE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx']);
const IGNORED_DIRS = new Set(['node_modules', 'dist', '.next', 'coverage']);

const failures = [];
let passCount = 0;

function check(condition, message) {
  if (!condition) {
    console.error(`[FAIL] ${message}`);
    failures.push(message);
  } else {
    console.log(`[PASS] ${message}`);
    passCount += 1;
  }
}

function collectFiles(targetPath) {
  if (!fs.existsSync(targetPath)) {
    return [];
  }
  const stat = fs.statSync(targetPath);
  if (stat.isFile()) {
    return [targetPath];
  }
  const results = [];
  for (const entry of fs.readdirSync(targetPath, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const fullPath = path.join(targetPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(fullPath));
    } else if (CODE_EXTENSIONS.has(path.extname(entry.name))) {
      results.push(fullPath);
    }
  }
  return results;
}

function readRel(relPath) {
  const fullPath = path.join(ROOT_DIR, relPath);
  check(fs.existsSync(fullPath), `${relPath} exists`);
  return fs.existsSync(fullPath) ? fs.readFileSync(fullPath, 'utf8') : '';
}

console.log('='.repeat(70));
console.log('DukaanMitra Brand, Copy & Pricing Parity Validator');
console.log('='.repeat(70));

// 1. Scan merchant-facing files for banned jargon
console.log('\n[1/3] Scanning apps/mitra-os-web and apps/dukaan-in-next for banned jargon...');
const filesToScan = SCAN_TARGETS.flatMap(collectFiles);
const jargonHits = [];

for (const filePath of filesToScan) {
  const content = fs.readFileSync(filePath, 'utf8');
  const relPath = path.relative(ROOT_DIR, filePath);
  for (const term of BANNED_JARGON) {
    if (content.includes(term)) {
      jargonHits.push(`${relPath} contains banned term "${term}"`);
    }
  }
}

check(
  jargonHits.length === 0,
  jargonHits.length === 0
    ? `Zero banned jargon terms found across ${filesToScan.length} source files`
    : `Found ${jargonHits.length} banned jargon occurrence(s):\n  - ${jargonHits.join('\n  - ')}`
);

// 2. Verify consistent D monogram across runtime catalog defaults, navbar, login page, and loading screen
console.log('\n[2/3] Checking brand monogram consistency...');
const coreCatalogDefaultsSrc = readRel('apps/core-engine/src/core/catalog/catalog.defaults.ts');
const mitraCatalogClientSrc = readRel('apps/mitra-os-web/lib/catalogClient.ts');
const nextCatalogSrc = readRel('apps/dukaan-in-next/src/lib/catalog.ts');

check(
  coreCatalogDefaultsSrc.includes('monogram: "D"') || coreCatalogDefaultsSrc.includes("monogram: 'D'"),
  'core-engine catalog defaults define "D" monogram'
);
check(
  mitraCatalogClientSrc.includes('monogram: "D"') || mitraCatalogClientSrc.includes("monogram: 'D'"),
  'mitra-os-web catalog fallback defines "D" monogram'
);

const layoutSrc = readRel('apps/mitra-os-web/components/Layout.tsx');
check(
  (/<span[^>]*>(?:D|\{brand\.monogram\})<\/span>/.test(layoutSrc)) && !/<span[^>]*>B<\/span>/.test(layoutSrc),
  'Layout.tsx public navbar displays "D" monogram via runtime catalog (no "B" badge)'
);

const loginSrc = readRel('apps/mitra-os-web/components/LoginPage.tsx');
check(
  />\s*(?:D|\{brand\.monogram\})\s*<\/(div|span)>/.test(loginSrc),
  'LoginPage.tsx displays "D" monogram via runtime catalog'
);

const appSrc = readRel('apps/mitra-os-web/App.tsx');
check(
  /<span[^>]*>(?:D|\{brand\.monogram\})<\/span>/.test(appSrc),
  'App.tsx loading screen displays "D" monogram'
);

// 3. Verify pricing tier parity (₹0 / ₹299 / ₹899) across runtime catalog defaults, both apps, and checkout routes
console.log('\n[3/3] Checking pricing tier parity (₹0 / ₹299 / ₹899)...');

for (const [label, src] of [
  ['core-engine catalog.defaults.ts', coreCatalogDefaultsSrc],
  ['mitra-os-web catalogClient.ts', mitraCatalogClientSrc],
  ['dukaan-in-next lib/catalog.ts', nextCatalogSrc],
]) {
  check(
    src.includes('Khata Basic') &&
      src.includes('Merchant Pro') &&
      src.includes('299') &&
      src.includes('Growth + Supply') &&
      src.includes('899') &&
      !src.includes('1999') &&
      !src.includes('4999'),
    `${label} defines aligned Khata Basic (₹0), Merchant Pro (₹299), and Growth + Supply (₹899) tiers`
  );
}

const landingSrc = readRel('apps/mitra-os-web/components/LandingPage.tsx');
check(
  landingSrc.includes('useCatalog') &&
    !landingSrc.includes('highPrice: "499"') &&
    !landingSrc.includes('14-day free trial'),
  'LandingPage.tsx binds pricing cards, JSON-LD offers, and FAQ to runtime catalog'
);

const pricingCompSrc = readRel('apps/mitra-os-web/components/Pricing.tsx');
check(
  pricingCompSrc.includes('useCatalog') &&
    pricingCompSrc.includes('planId={p.id}') &&
    !pricingCompSrc.includes('₹599'),
  'Pricing.tsx binds plans and checkout planId to runtime catalog'
);

check(
  loginSrc.includes('useCatalog') && !loginSrc.includes('₹599'),
  'LoginPage.tsx binds plan strip to runtime catalog (no ₹599)'
);

const nextLandingPricingSrc = readRel('apps/dukaan-in-next/src/components/landing/pricing.tsx');
check(
  (nextLandingPricingSrc.includes('getCatalogForStorefront') || nextLandingPricingSrc.includes('FALLBACK_PLANS')) &&
    !nextLandingPricingSrc.includes('₹1,999') &&
    !nextLandingPricingSrc.includes('₹4,999'),
  'dukaan-in-next landing/pricing.tsx consumes runtime catalog plans'
);

const nextPricingPageSrc = readRel('apps/dukaan-in-next/src/app/[locale]/pricing/page.tsx');
check(
  nextPricingPageSrc.includes('getCatalogForStorefront') &&
    !nextPricingPageSrc.includes('₹499') &&
    !nextPricingPageSrc.includes('₹999'),
  'dukaan-in-next pricing/page.tsx consumes runtime catalog plans'
);

const createOrderSrc = readRel('apps/dukaan-in-next/src/app/api/create-order/route.ts');
check(
  createOrderSrc.includes('fetchAuthoritativePlan') &&
    !createOrderSrc.includes('1999') &&
    !createOrderSrc.includes('4999'),
  'dukaan-in-next create-order/route.ts resolves authoritative INR plans from runtime catalog (no ₹1999/₹4999)'
);

const nextLayoutSrc = readRel('apps/dukaan-in-next/src/app/[locale]/layout.tsx');
check(
  !nextLayoutSrc.includes('"price": "1999"') &&
    nextLayoutSrc.includes('getCatalogForStorefront') &&
    nextLayoutSrc.includes('String(lowPrice)') &&
    nextLayoutSrc.includes('String(highPrice)'),
  'dukaan-in-next layout.tsx JSON-LD offers bind dynamically to runtime catalog'
);

console.log('\n' + '='.repeat(70));
if (failures.length > 0) {
  console.error(`FAILED: ${failures.length} check(s) failed (${passCount} passed).`);
  console.log('='.repeat(70));
  process.exit(1);
}
console.log(`SUCCESS: All ${passCount} brand, copy, and pricing parity checks passed!`);
console.log('='.repeat(70));
