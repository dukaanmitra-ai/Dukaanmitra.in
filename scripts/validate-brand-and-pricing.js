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

// 2. Verify consistent D monogram across public navbar, login page, and loading screen
console.log('\n[2/3] Checking brand monogram consistency...');
const layoutSrc = readRel('apps/mitra-os-web/components/Layout.tsx');
check(
  /<span[^>]*>D<\/span>/.test(layoutSrc) && !/<span[^>]*>B<\/span>/.test(layoutSrc),
  'Layout.tsx public navbar displays "D" monogram (no "B" badge)'
);

const loginSrc = readRel('apps/mitra-os-web/components/LoginPage.tsx');
check(
  />\s*D\s*<\/(div|span)>/.test(loginSrc),
  'LoginPage.tsx displays "D" monogram'
);

const appSrc = readRel('apps/mitra-os-web/App.tsx');
check(
  /<span[^>]*>D<\/span>/.test(appSrc),
  'App.tsx loading screen displays "D" monogram'
);

// 3. Verify pricing tier parity (₹0 / ₹299 / ₹899) across canonical catalog, both apps, and checkout route
console.log('\n[3/3] Checking pricing tier parity (₹0 / ₹299 / ₹899)...');

const catalogSrc = readRel('packages/plan-catalog/index.ts');
check(
  catalogSrc.includes('name: "Khata Basic"') &&
    catalogSrc.includes('monthlyPriceInr: 0') &&
    catalogSrc.includes('priceDisplay: "Free Forever"') &&
    catalogSrc.includes('name: "Merchant Pro"') &&
    catalogSrc.includes('monthlyPriceInr: 299') &&
    catalogSrc.includes('priceDisplay: "₹299"') &&
    catalogSrc.includes('name: "Growth + Supply"') &&
    catalogSrc.includes('monthlyPriceInr: 899') &&
    catalogSrc.includes('priceDisplay: "₹899"'),
  'packages/plan-catalog/index.ts defines canonical Khata Basic (₹0), Merchant Pro (₹299), and Growth + Supply (₹899)'
);

const landingSrc = readRel('apps/mitra-os-web/components/LandingPage.tsx');
check(
  (landingSrc.includes('CANONICAL_PLANS') ||
    (landingSrc.includes('Khata Basic') &&
      landingSrc.includes('Merchant Pro') &&
      landingSrc.includes('₹299/mo') &&
      landingSrc.includes('Growth + Supply') &&
      landingSrc.includes('₹899/mo'))),
  'LandingPage.tsx pricing cards reflect Khata Basic, Merchant Pro (₹299/mo), and Growth + Supply (₹899/mo)'
);
check(
  landingSrc.includes('lowPrice: "0"') &&
    landingSrc.includes('highPrice: "899"') &&
    !landingSrc.includes('highPrice: "499"'),
  'LandingPage.tsx JSON-LD offers reflect ₹0 to ₹899 range'
);
check(
  !landingSrc.includes('14-day free trial') &&
    (landingSrc.includes('CANONICAL_PLANS') ||
      (landingSrc.includes('₹299/mo') && landingSrc.includes('₹899/mo'))),
  'LandingPage.tsx FAQ pricing copy matches ₹0 / ₹299/mo / ₹899/mo tiers'
);

const pricingCompSrc = readRel('apps/mitra-os-web/components/Pricing.tsx');
check(
  pricingCompSrc.includes('CANONICAL_PLANS') &&
    !pricingCompSrc.includes('₹499') &&
    !pricingCompSrc.includes('₹599') &&
    !pricingCompSrc.includes('₹999'),
  'Pricing.tsx renders canonical Khata Basic (Free Forever), Merchant Pro (₹299/mo), and Growth + Supply (₹899/mo) catalog'
);

check(
  (loginSrc.includes('Plans ({PLAN_PRICE_SUMMARY})') ||
    loginSrc.includes('Plans (₹0 / ₹299 / ₹899)')) &&
    !loginSrc.includes('₹599'),
  'LoginPage.tsx footer advertises Plans (₹0 / ₹299 / ₹899)'
);

const nextLandingPricingSrc = readRel('apps/dukaan-in-next/src/components/landing/pricing.tsx');
check(
  nextLandingPricingSrc.includes('CANONICAL_PLANS') &&
    !nextLandingPricingSrc.includes('₹499') &&
    !nextLandingPricingSrc.includes('₹999'),
  'dukaan-in-next landing/pricing.tsx renders canonical ₹0/Free, ₹299, and ₹899 tiers'
);

const nextPricingPageSrc = readRel('apps/dukaan-in-next/src/app/[locale]/pricing/page.tsx');
const nextPricingClientSrc = readRel('apps/dukaan-in-next/src/app/[locale]/pricing/pricing-client.tsx');
check(
  nextPricingPageSrc.includes('PricingClient') &&
    nextPricingClientSrc.includes('CANONICAL_PLANS') &&
    !nextPricingPageSrc.includes('₹499') &&
    !nextPricingPageSrc.includes('₹999') &&
    !nextPricingClientSrc.includes('₹499') &&
    !nextPricingClientSrc.includes('₹999'),
  'dukaan-in-next pricing page renders canonical Khata Basic (₹0), Merchant Pro (₹299), and Growth + Supply (₹899)'
);

const createOrderSrc = readRel('apps/dukaan-in-next/src/app/api/create-order/route.ts');
check(
  createOrderSrc.includes('getPaidPlanById') &&
    createOrderSrc.includes('merchant_pro') &&
    createOrderSrc.includes('growth_supply') &&
    !createOrderSrc.includes('1999') &&
    !createOrderSrc.includes('4999'),
  'dukaan-in-next create-order/route.ts charges aligned canonical tiers from plan-catalog (no ₹1999/₹4999)'
);

const nextLayoutSrc = readRel('apps/dukaan-in-next/src/app/[locale]/layout.tsx');
check(
  !nextLayoutSrc.includes('"price": "1999"') &&
    nextLayoutSrc.includes('"lowPrice": "0"') &&
    nextLayoutSrc.includes('"highPrice": "899"'),
  'dukaan-in-next layout.tsx JSON-LD offers align with ₹0 to ₹899'
);

console.log('\n' + '='.repeat(70));
if (failures.length > 0) {
  console.error(`FAILED: ${failures.length} check(s) failed (${passCount} passed).`);
  console.log('='.repeat(70));
  process.exit(1);
}
console.log(`SUCCESS: All ${passCount} brand, copy, and pricing parity checks passed!`);
console.log('='.repeat(70));
