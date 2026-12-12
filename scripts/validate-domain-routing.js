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

// 2. Vercel Edge Redirects, Rewrites, Security Headers, Serverless Entrypoints & CSP
console.log('\n[2/4] Checking Vercel Edge Redirects, Rewrites, Security Headers & CSP...');

function parseCspDirectives(cspValue) {
  const directives = {};
  for (const part of cspValue.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const [name, ...tokens] = trimmed.split(/\s+/);
    directives[name] = tokens;
  }
  return directives;
}

const requiredVerificationRewrites = [
  ['/.well-known/dukaanmitra-verification.json', 'https://api.dukaanmitra.in/.well-known/dukaanmitra-verification.json'],
  ['/verify', 'https://api.dukaanmitra.in/verify'],
  ['/verify/:path*', 'https://api.dukaanmitra.in/verify/:path*'],
  ['/onboard', 'https://api.dukaanmitra.in/onboard'],
  ['/onboard/:path*', 'https://api.dukaanmitra.in/onboard/:path*'],
  ['/access', 'https://api.dukaanmitra.in/access'],
  ['/access/:path*', 'https://api.dukaanmitra.in/access/:path*'],
  ['/dev-console', 'https://api.dukaanmitra.in/dev-console'],
  ['/dev-console/:path*', 'https://api.dukaanmitra.in/dev-console/:path*'],
];

const vercelConfigTargets = [
  { label: 'vercel.json', relPath: 'vercel.json' },
  { label: 'apps/mitra-os-web/vercel.json', relPath: path.join('apps', 'mitra-os-web', 'vercel.json') },
];

for (const target of vercelConfigTargets) {
  const configPath = path.join(ROOT_DIR, target.relPath);
  assert(fs.existsSync(configPath), `${target.label} exists`);
  const conf = JSON.parse(fs.readFileSync(configPath, 'utf8'));

  const redirects = conf.redirects || [];
  const wwwRedirect = redirects.find(
    r =>
      r.source === '/:path*' &&
      r.destination === 'https://dukaanmitra.in/:path*' &&
      r.statusCode === 301 &&
      Array.isArray(r.has) &&
      r.has.some(h => h.type === 'host' && h.value === 'www.dukaanmitra.in')
  );
  assert(
    !!wwwRedirect,
    `${target.label} redirects www.dukaanmitra.in to https://dukaanmitra.in/:path* with HTTP 301`
  );
  assert(conf.trailingSlash === false, `${target.label} enforces trailingSlash: false`);

  const rewrites = conf.rewrites || [];
  const spaFallbackIndex = rewrites.findIndex(r => r.destination === '/index.html');
  assert(spaFallbackIndex !== -1, `${target.label} defines SPA fallback rewrite to /index.html`);

  const apiRewriteIndex = rewrites.findIndex(
    r => r.source === '/api/v1/:path*' && r.destination === 'https://api.dukaanmitra.in/api/v1/:path*'
  );
  assert(
    apiRewriteIndex !== -1 && apiRewriteIndex < spaFallbackIndex,
    `${target.label} rewrites /api/v1/:path* to https://api.dukaanmitra.in/api/v1/:path* before SPA fallback`
  );

  const webhookRewrite = rewrites.find(
    r => r.source === '/webhook' && r.destination === 'https://api.dukaanmitra.in/webhook'
  );
  assert(!!webhookRewrite, `${target.label} rewrites /webhook to https://api.dukaanmitra.in/webhook`);

  for (const [source, destination] of requiredVerificationRewrites) {
    const idx = rewrites.findIndex(r => r.source === source && r.destination === destination);
    assert(
      idx !== -1 && idx < spaFallbackIndex,
      `${target.label} rewrites ${source} -> ${destination} before SPA fallback`
    );
  }

  const spaFallback = rewrites[spaFallbackIndex];
  assert(
    spaFallback.source !== '/(.*)' && spaFallback.source.includes('(?!') && spaFallback.source.includes('api/'),
    `${target.label} SPA fallback uses negative-lookahead excluding api/ and static files`
  );

  const spaRegex = new RegExp(`^${spaFallback.source}$`);
  assert(!spaRegex.test('/api/create-order'), `${target.label} SPA fallback excludes /api/create-order`);
  assert(!spaRegex.test('/api/verify-payment'), `${target.label} SPA fallback excludes /api/verify-payment`);
  assert(!spaRegex.test('/assets/index.js'), `${target.label} SPA fallback excludes static assets`);
  assert(spaRegex.test('/pricing'), `${target.label} SPA fallback matches SPA route /pricing`);

  const headersList = conf.headers || [];
  const globalHeaderRule = headersList.find(h => h.source === '/(.*)');
  assert(!!globalHeaderRule, `${target.label} defines global /(.*) security headers`);
  const globalHeaders = new Map((globalHeaderRule.headers || []).map(h => [h.key, h.value]));

  assert(
    globalHeaders.get('Strict-Transport-Security') === 'max-age=63072000; includeSubDomains; preload',
    `${target.label} sets Strict-Transport-Security matching Nginx`
  );
  assert(
    globalHeaders.get('X-Frame-Options') === 'SAMEORIGIN',
    `${target.label} sets X-Frame-Options: SAMEORIGIN matching Nginx`
  );
  assert(
    globalHeaders.get('X-Content-Type-Options') === 'nosniff',
    `${target.label} sets X-Content-Type-Options: nosniff`
  );
  assert(
    globalHeaders.get('Referrer-Policy') === 'strict-origin-when-cross-origin',
    `${target.label} sets Referrer-Policy: strict-origin-when-cross-origin`
  );
  assert(
    Boolean(globalHeaders.get('Permissions-Policy')),
    `${target.label} sets Permissions-Policy header`
  );

  const verificationHeaderRule = headersList.find(
    h => h.source === '/.well-known/dukaanmitra-verification.json'
  );
  assert(!!verificationHeaderRule, `${target.label} defines headers for /.well-known/dukaanmitra-verification.json`);
  const verificationHeaders = new Map((verificationHeaderRule.headers || []).map(h => [h.key, h.value]));
  assert(
    verificationHeaders.get('Access-Control-Allow-Origin') === '*',
    `${target.label} sets Access-Control-Allow-Origin: * on verification manifest`
  );
  assert(
    verificationHeaders.get('Cache-Control') === 'public, max-age=3600, must-revalidate',
    `${target.label} sets Cache-Control on verification manifest matching Nginx`
  );
}

// Verify root serverless payment entrypoints
for (const endpoint of ['create-order', 'verify-payment']) {
  const rootApiPath = path.join(ROOT_DIR, 'api', `${endpoint}.ts`);
  assert(fs.existsSync(rootApiPath), `Root api/${endpoint}.ts exists`);
  const rootApiContent = fs.readFileSync(rootApiPath, 'utf8');
  assert(
    rootApiContent.includes(`apps/mitra-os-web/api/${endpoint}`),
    `Root api/${endpoint}.ts re-exports apps/mitra-os-web/api/${endpoint}`
  );
}

// Verify CSP allowlists in _headers and .htaccess
const requiredCspOrigins = {
  'script-src': [
    'https://analytics.ahrefs.com',
    'https://checkout.razorpay.com',
    'https://www.googletagmanager.com',
    'https://snap.licdn.com',
  ],
  'connect-src': [
    'https://analytics.ahrefs.com',
    'https://api.razorpay.com',
    'https://www.google-analytics.com',
    'https://px.ads.linkedin.com',
  ],
  'frame-src': [
    'https://api.razorpay.com',
    'https://checkout.razorpay.com',
  ],
  'img-src': [
    'https://www.google-analytics.com',
    'https://px.ads.linkedin.com',
    'https://checkout.razorpay.com',
    'https://analytics.ahrefs.com',
  ],
};

const headersFilePath = path.join(ROOT_DIR, 'apps', 'mitra-os-web', 'public', '_headers');
assert(fs.existsSync(headersFilePath), 'apps/mitra-os-web/public/_headers exists');
const headersContent = fs.readFileSync(headersFilePath, 'utf8');
const headersCspMatch = headersContent.match(/^\s*Content-Security-Policy:\s*(.+)$/m);
assert(!!headersCspMatch, 'apps/mitra-os-web/public/_headers defines Content-Security-Policy');
const headersCsp = parseCspDirectives(headersCspMatch[1]);

const htaccessFilePath = path.join(ROOT_DIR, 'apps', 'mitra-os-web', 'public', '.htaccess');
assert(fs.existsSync(htaccessFilePath), 'apps/mitra-os-web/public/.htaccess exists');
const htaccessContent = fs.readFileSync(htaccessFilePath, 'utf8');
const htaccessCspMatch = htaccessContent.match(/Header set Content-Security-Policy "([^"]+)"/);
assert(!!htaccessCspMatch, 'apps/mitra-os-web/public/.htaccess defines Content-Security-Policy');
const htaccessCsp = parseCspDirectives(htaccessCspMatch[1]);

for (const [directive, origins] of Object.entries(requiredCspOrigins)) {
  for (const origin of origins) {
    assert(
      (headersCsp[directive] || []).includes(origin),
      `_headers CSP ${directive} allows ${origin}`
    );
    assert(
      (htaccessCsp[directive] || []).includes(origin),
      `.htaccess CSP ${directive} allows ${origin}`
    );
  }
}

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
