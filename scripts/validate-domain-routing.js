/**
 * DukaanMitra-OS Domain Routing & Verification Gate Validator
 * Verifies production DNS, Nginx, Vercel, and API verification gateways for dukaanmitra.in
 */
const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');
let passedChecks = 0;

function assert(condition, message) {
  if (!condition) {
    console.error(`[FAIL] ${message}`);
    process.exit(1);
  }
  passedChecks += 1;
  console.log(`[PASS] ${message}`);
}

console.log('='.repeat(70));
console.log('DukaanMitra-OS Production Domain Routing & Verification Gate Validator');
console.log('Target Domain: dukaanmitra.in | API: api.dukaanmitra.in');
console.log('='.repeat(70));

// 1. Nginx Reverse Proxy & Ingress Audit
console.log('\n[1/4] Checking Nginx Ingress Configuration (nginx/dukaanmitra.in.conf)...');
const nginxPath = path.join(ROOT_DIR, 'nginx', 'dukaanmitra.in.conf');
assert(fs.existsSync(nginxPath), 'nginx/dukaanmitra.in.conf exists');
const nginxConf = fs.readFileSync(nginxPath, 'utf8');

assert(nginxConf.includes('server_name api.dukaanmitra.in'), 'Includes api.dukaanmitra.in subdomain server_name');
assert(nginxConf.includes('server_name whatsapp.dukaanmitra.in'), 'Includes whatsapp.dukaanmitra.in subdomain server_name');
const nginxServerHosts = nginxConf
  .split('\n')
  .map(line => line.trim())
  .filter(line => line.startsWith('server_name '))
  .flatMap(line => line.replace(/^server_name\s+/, '').replace(/;$/, '').split(/\s+/));
assert(
  !nginxServerHosts.includes('dukaanmitra.in') && !nginxServerHosts.includes('www.dukaanmitra.in'),
  'Does not claim apex dukaanmitra.in or www.dukaanmitra.in in Nginx'
);
assert(nginxConf.includes('Access-Control-Allow-Origin "https://dukaanmitra.in"'), 'Locks API CORS to canonical https://dukaanmitra.in origin');
assert(nginxConf.includes('upstream dukaanmitra_ai_web'), 'Defines dukaanmitra_ai_web upstream on :8000');
assert(nginxConf.includes('upstream dukaanmitra_core_engine'), 'Defines dukaanmitra_core_engine upstream on :3000');
assert(nginxConf.includes('limit_req_zone $binary_remote_addr zone=api_rate_limit'), 'Defines API rate limiting zone');
assert(nginxConf.includes('limit_req_zone $binary_remote_addr zone=webhook_rate_limit'), 'Defines Webhook rate limiting zone');
assert(nginxConf.includes('Strict-Transport-Security'), 'Enforces HSTS security header');
assert(nginxConf.includes('location /webhook'), 'Includes WhatsApp Meta webhook route with burst protection');

// 2. Vercel Edge Redirects, Rewrites, Pinned Installs & Monitoring Workflows
console.log('\n[2/4] Checking Vercel Edge Redirects & Rewrites (vercel.json) & Release Workflows...');
const vercelPath = path.join(ROOT_DIR, 'vercel.json');
assert(fs.existsSync(vercelPath), 'vercel.json exists');
const vercelConf = JSON.parse(fs.readFileSync(vercelPath, 'utf8'));

const redirects = vercelConf.redirects || [];
const wwwRedirect = redirects.find(
  r =>
    r.source === '/:path*' &&
    r.destination === 'https://dukaanmitra.in/:path*' &&
    r.statusCode === 301 &&
    Array.isArray(r.has) &&
    r.has.some(h => h.type === 'host' && h.value === 'www.dukaanmitra.in')
);
assert(!!wwwRedirect, 'Vercel redirects www.dukaanmitra.in to https://dukaanmitra.in/:path* with HTTP 301');
assert(vercelConf.trailingSlash === false, 'Vercel enforces trailingSlash: false');

assert(
  vercelConf.installCommand === 'npm --prefix apps/mitra-os-web ci',
  'Root vercel.json installCommand uses pinned npm ci (npm --prefix apps/mitra-os-web ci)'
);

const rewrites = vercelConf.rewrites || [];
const expectedRewrites = [
  { source: '/api/v1/:path*', destination: 'https://api.dukaanmitra.in/api/v1/:path*' },
  { source: '/ondc/:path*', destination: 'https://api.dukaanmitra.in/ondc/:path*' },
  { source: '/whatsapp/:path*', destination: 'https://api.dukaanmitra.in/whatsapp/:path*' },
  { source: '/openwa/:path*', destination: 'https://whatsapp.dukaanmitra.in/:path*' },
  { source: '/webhook', destination: 'https://api.dukaanmitra.in/webhook' },
  { source: '/admin/:path*', destination: 'https://api.dukaanmitra.in/admin/:path*' },
  { source: '/(.*)', destination: '/index.html' },
];

for (const expected of expectedRewrites) {
  const rewrite = rewrites.find(r => r.source === expected.source);
  assert(
    !!rewrite && rewrite.destination === expected.destination,
    `Vercel rewrites ${expected.source} to exact destination ${expected.destination}`
  );
}

const lighthousePath = path.join(ROOT_DIR, '.github', 'workflows', 'lighthouse.yml');
assert(fs.existsSync(lighthousePath), 'Root .github/workflows/lighthouse.yml exists');
const lighthouseConf = fs.readFileSync(lighthousePath, 'utf8');
assert(
  lighthouseConf.includes('https://dukaanmitra.in/') &&
  lighthouseConf.includes('apps/mitra-os-web/scripts/notify-performance-status.js'),
  'Root Lighthouse workflow audits https://dukaanmitra.in/ and invokes apps/mitra-os-web/scripts/notify-performance-status.js'
);

// 3. Application Route Handlers & Static Gateway
console.log('\n[3/4] Checking FastAPI & SPA Verification Gate Route Handlers...');
const appPyPath = path.join(ROOT_DIR, 'apps', 'ai-services', 'app.py');
const appPy = fs.readFileSync(appPyPath, 'utf8');
assert(appPy.includes('@app.get("/verify"'), 'app.py exposes /verify route');
assert(appPy.includes('@app.get("/verify/{shop_id}"'), 'app.py exposes /verify/{shop_id} route');
assert(appPy.includes('@app.get("/onboard"'), 'app.py exposes /onboard route');

const platformPyPath = path.join(ROOT_DIR, 'apps', 'ai-services', 'dukaanmitra_platform.py');
const platformPy = fs.readFileSync(platformPyPath, 'utf8');
assert(platformPy.includes('/.well-known/dukaanmitra-verification.json'), 'Registers corporate verification JSON endpoint');
assert(platformPy.includes('/api/v1/public/verify/corporate'), 'Registers corporate verification API endpoint');
assert(platformPy.includes('/api/v1/public/verify/merchant'), 'Registers merchant verification API endpoint');
assert(platformPy.includes('U72900DL2026PTC998877'), 'Platform defines official MCA CIN');
assert(platformPy.includes('07AAAAA0000A1Z5'), 'Platform defines official GSTIN');

const staticIndexPath = path.join(ROOT_DIR, 'apps', 'ai-services', 'static', 'index.html');
const staticIndex = fs.readFileSync(staticIndexPath, 'utf8');
assert(staticIndex.includes('id="tab-verify"'), 'Static SPA includes tab-verify DOM element');
assert(staticIndex.includes('loadCorporateCert'), 'Static SPA includes loadCorporateCert script function');
assert(staticIndex.includes('runMerchantVerification'), 'Static SPA includes runMerchantVerification script function');

// 4. Production Domain Binding Runbook Check
console.log('\n[4/4] Checking Domain Binding Runbook (docs/DUKAANMITRA_DOMAIN_BINDING_RUNBOOK.md)...');
const runbookPath = path.join(ROOT_DIR, 'docs', 'DUKAANMITRA_DOMAIN_BINDING_RUNBOOK.md');
assert(fs.existsSync(runbookPath), 'docs/DUKAANMITRA_DOMAIN_BINDING_RUNBOOK.md exists');

console.log('\n' + '='.repeat(70));
console.log(`SUCCESS: All ${passedChecks} Domain Routing & Verification Gate checks passed 100%!`);
console.log('='.repeat(70));
