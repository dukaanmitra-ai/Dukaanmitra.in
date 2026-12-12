const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
let hasErrors = false;

function check(desc, fn) {
  try {
    fn();
    console.log(`[PASS] ${desc}`);
  } catch (err) {
    console.error(`[FAIL] ${desc}: ${err.message}`);
    hasErrors = true;
  }
}

const EXPECTED_VERCEL_REWRITES = [
  { source: '/api/v1/:path*', destination: 'https://api.dukaanmitra.in/api/v1/:path*' },
  { source: '/ondc/:path*', destination: 'https://api.dukaanmitra.in/ondc/:path*' },
  { source: '/whatsapp/:path*', destination: 'https://api.dukaanmitra.in/whatsapp/:path*' },
  { source: '/openwa/:path*', destination: 'https://whatsapp.dukaanmitra.in/:path*' },
  { source: '/webhook', destination: 'https://api.dukaanmitra.in/webhook' },
  { source: '/admin/:path*', destination: 'https://api.dukaanmitra.in/admin/:path*' },
  { source: '/(.*)', destination: '/index.html' },
];

function verifyRewrites(rewrites, label) {
  if (!Array.isArray(rewrites) || rewrites.length === 0) {
    throw new Error(`Missing rewrites array in ${label}`);
  }
  for (const expected of EXPECTED_VERCEL_REWRITES) {
    const match = rewrites.find(r => r.source === expected.source);
    if (!match) {
      throw new Error(`Missing rewrite for source "${expected.source}" in ${label}`);
    }
    if (match.destination !== expected.destination) {
      throw new Error(
        `Rewrite destination mismatch for "${expected.source}" in ${label}: expected "${expected.destination}", got "${match.destination}"`
      );
    }
  }
}

console.log("=== DukaanMitra-OS Multi-Platform Deployment & Dev Console Validator ===\n");

// 1. GitHub Actions CI/CD & Workflow Integrity
check("GitHub Actions CI/CD Workflow uses workspace-scoped caches and checks all web apps", () => {
  const file = path.join(ROOT, '.github', 'workflows', 'ci-cd.yml');
  if (!fs.existsSync(file)) throw new Error("ci-cd.yml not found");
  const content = fs.readFileSync(file, 'utf8');
  if (!content.includes('actions/checkout@v4')) throw new Error("Missing checkout action");
  if (!content.includes('npm test')) throw new Error("Missing npm test execution");

  // Ensure bare root `npm ci` is not invoked (no root package-lock.json exists)
  const bareRootNpmCi = /^\s*npm\s+ci\s*$/m;
  if (bareRootNpmCi.test(content)) {
    throw new Error("ci-cd.yml must not invoke bare root `npm ci` without --prefix");
  }

  // Verify explicit cache-dependency-path entries for every workspace lockfile & Python requirements
  const requiredCachePaths = [
    'apps/core-engine/package-lock.json',
    'apps/mitra-os-web/package-lock.json',
    'apps/dukaan-in-next/package-lock.json',
    'apps/ai-services/requirements.txt',
  ];
  for (const depPath of requiredCachePaths) {
    const pattern = new RegExp(`cache-dependency-path:\\s*['"]?${depPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"]?`);
    if (!pattern.test(content)) {
      throw new Error(`Missing cache-dependency-path for ${depPath}`);
    }
    if (!fs.existsSync(path.join(ROOT, depPath))) {
      throw new Error(`Referenced lockfile/requirements path does not exist: ${depPath}`);
    }
  }

  // Verify mitra-os-web checks
  const requiredMitraChecks = [
    'npm --prefix apps/mitra-os-web ci',
    'npm --prefix apps/mitra-os-web run lint',
    'tsc',
    'vitest run',
    'npm --prefix apps/mitra-os-web run build',
  ];
  for (const cmd of requiredMitraChecks) {
    if (!content.includes(cmd)) {
      throw new Error(`ci-cd.yml missing mitra-os-web step containing "${cmd}"`);
    }
  }

  // Verify dukaan-in-next checks
  const requiredNextChecks = [
    'npm --prefix apps/dukaan-in-next ci',
    'npm --prefix apps/dukaan-in-next run lint',
    'npm --prefix apps/dukaan-in-next run build',
  ];
  for (const cmd of requiredNextChecks) {
    if (!content.includes(cmd)) {
      throw new Error(`ci-cd.yml missing dukaan-in-next step containing "${cmd}"`);
    }
  }
});

check("GitHub Pages workflow (.github/workflows/deploy-mitra-os-web.yml) uses pinned npm ci and gates upload on lint/typecheck/tests", () => {
  const file = path.join(ROOT, '.github', 'workflows', 'deploy-mitra-os-web.yml');
  if (!fs.existsSync(file)) throw new Error("deploy-mitra-os-web.yml not found");
  const content = fs.readFileSync(file, 'utf8');

  if (content.includes('npm --prefix apps/mitra-os-web install')) {
    throw new Error("deploy-mitra-os-web.yml must use pinned `npm --prefix apps/mitra-os-web ci`, not `npm install`");
  }
  if (!content.includes('npm --prefix apps/mitra-os-web ci')) {
    throw new Error("deploy-mitra-os-web.yml missing `npm --prefix apps/mitra-os-web ci`");
  }

  const uploadIdx = content.indexOf('actions/upload-pages-artifact');
  if (uploadIdx === -1) throw new Error("deploy-mitra-os-web.yml missing actions/upload-pages-artifact");

  const gates = [
    'npm --prefix apps/mitra-os-web run lint',
    'tsc',
    'vitest run',
    'npm --prefix apps/mitra-os-web run build',
  ];
  for (const gate of gates) {
    const idx = content.indexOf(gate);
    if (idx === -1) throw new Error(`deploy-mitra-os-web.yml missing pre-deploy gate "${gate}"`);
    if (idx > uploadIdx) throw new Error(`deploy-mitra-os-web.yml gate "${gate}" must run before upload-pages-artifact`);
  }
});

check("Root Lighthouse workflow (.github/workflows/lighthouse.yml) is promoted and properly configured", () => {
  const file = path.join(ROOT, '.github', 'workflows', 'lighthouse.yml');
  if (!fs.existsSync(file)) throw new Error("Root .github/workflows/lighthouse.yml not found");
  const content = fs.readFileSync(file, 'utf8');

  if (!content.includes('schedule:') || !content.includes('workflow_dispatch')) {
    throw new Error("lighthouse.yml must trigger on schedule and workflow_dispatch");
  }
  if (!content.includes('https://dukaanmitra.in/')) {
    throw new Error("lighthouse.yml must audit https://dukaanmitra.in/");
  }
  if (!content.includes('apps/mitra-os-web/scripts/notify-performance-status.js')) {
    throw new Error("lighthouse.yml must invoke apps/mitra-os-web/scripts/notify-performance-status.js");
  }
  if (!fs.existsSync(path.join(ROOT, 'apps', 'mitra-os-web', 'scripts', 'notify-performance-status.js'))) {
    throw new Error("Notifier script apps/mitra-os-web/scripts/notify-performance-status.js not found");
  }
  if (!content.includes('lighthouse-report-json')) {
    throw new Error("lighthouse.yml must upload lighthouse-report-json artifact");
  }
  if (/cache:\s*['"]?npm['"]?/.test(content) && !content.includes('cache-dependency-path:')) {
    throw new Error("lighthouse.yml must not configure cache: 'npm' without cache-dependency-path");
  }
});

check("Zero orphaned nested workflow files exist under apps/*/.github/workflows/", () => {
  const appsDir = path.join(ROOT, 'apps');
  if (!fs.existsSync(appsDir)) return;
  const orphaned = [];
  for (const entry of fs.readdirSync(appsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const nestedWorkflowsDir = path.join(appsDir, entry.name, '.github', 'workflows');
    if (fs.existsSync(nestedWorkflowsDir)) {
      const files = fs.readdirSync(nestedWorkflowsDir).filter(f => /\.(ya?ml)$/i.test(f));
      for (const f of files) {
        orphaned.push(path.join('apps', entry.name, '.github', 'workflows', f));
      }
    }
  }
  if (orphaned.length > 0) {
    throw new Error(`Found orphaned nested workflow file(s): ${orphaned.join(', ')}`);
  }
});

// Helper: recursively find CNAME files while skipping .git and node_modules
function findCnameFiles(dir, results = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      findCnameFiles(fullPath, results);
    } else if (entry.name === 'CNAME') {
      results.push(fullPath);
    }
  }
  return results;
}

function assertCanonicalWwwRedirect(json, label) {
  if (json.trailingSlash !== false) {
    throw new Error(`${label} must set "trailingSlash": false`);
  }
  const redirects = json.redirects || [];
  const wwwRedirect = redirects.find(
    (r) =>
      r.source === '/:path*' &&
      r.destination === 'https://dukaanmitra.in/:path*' &&
      r.statusCode === 301 &&
      Array.isArray(r.has) &&
      r.has.some((h) => h.type === 'host' && h.value === 'www.dukaanmitra.in')
  );
  if (!wwwRedirect) {
    throw new Error(
      `${label} is missing HTTP 301 redirect from www.dukaanmitra.in to https://dukaanmitra.in/:path*`
    );
  }
}

// 2. Vercel Configuration
check("Root vercel.json uses pinned npm ci, exact proxy rewrite destinations, and www 301 redirect", () => {
  const file = path.join(ROOT, 'vercel.json');
  const json = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (json.installCommand !== 'npm --prefix apps/mitra-os-web ci') {
    throw new Error(`Expected root vercel.json installCommand to be "npm --prefix apps/mitra-os-web ci", got "${json.installCommand}"`);
  }
  verifyRewrites(json.rewrites, 'root vercel.json');
  assertCanonicalWwwRedirect(json, 'root vercel.json');
});

check("apps/mitra-os-web/vercel.json is valid Vite SPA configuration with exact rewrites and www 301 redirect", () => {
  const file = path.join(ROOT, 'apps', 'mitra-os-web', 'vercel.json');
  const json = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (json.framework !== 'vite') throw new Error("Expected vite framework");
  verifyRewrites(json.rewrites, 'apps/mitra-os-web/vercel.json');
  assertCanonicalWwwRedirect(json, 'apps/mitra-os-web/vercel.json');
});

check("apps/dukaan-in-next/vercel.json is valid Next.js configuration with pinned npm ci", () => {
  const file = path.join(ROOT, 'apps', 'dukaan-in-next', 'vercel.json');
  const json = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (json.framework !== 'nextjs') throw new Error("Expected nextjs framework");
  if (json.installCommand !== 'npm ci') {
    throw new Error(`Expected apps/dukaan-in-next/vercel.json installCommand to be "npm ci", got "${json.installCommand}"`);
  }
});

check("No CNAME files claim dukaanmitra.in", () => {
  const cnameFiles = findCnameFiles(ROOT);
  const conflicting = cnameFiles.filter((filePath) => {
    const content = fs.readFileSync(filePath, 'utf8').toLowerCase();
    return content.includes('dukaanmitra.in');
  });
  if (conflicting.length > 0) {
    const relPaths = conflicting.map((p) => path.relative(ROOT, p)).join(', ');
    throw new Error(`Conflicting CNAME file(s) claiming dukaanmitra.in: ${relPaths}`);
  }
});

check("Nginx config is restricted to backend subdomains (api & whatsapp) with apex CORS", () => {
  const file = path.join(ROOT, 'nginx', 'dukaanmitra.in.conf');
  const content = fs.readFileSync(file, 'utf8');
  const serverNameLines = content
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('server_name '));
  for (const line of serverNameLines) {
    const hosts = line.replace(/^server_name\s+/, '').replace(/;$/, '').split(/\s+/);
    if (hosts.includes('dukaanmitra.in') || hosts.includes('www.dukaanmitra.in')) {
      throw new Error(`nginx/dukaanmitra.in.conf must not claim apex or www host: ${line}`);
    }
  }
  if (!content.includes('Access-Control-Allow-Origin "https://dukaanmitra.in"')) {
    throw new Error('Missing Access-Control-Allow-Origin "https://dukaanmitra.in" header');
  }
});

// 3. Railway Configuration
check("railway.json is valid JSON with healthcheck", () => {
  const file = path.join(ROOT, 'railway.json');
  const json = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!json.deploy || !json.deploy.healthcheckPath) throw new Error("Missing deploy.healthcheckPath");
});

check("railway.toml and Procfile exist", () => {
  const toml = path.join(ROOT, 'railway.toml');
  const proc = path.join(ROOT, 'Procfile');
  if (!fs.existsSync(toml)) throw new Error("Missing railway.toml");
  if (!fs.existsSync(proc)) throw new Error("Missing Procfile");
});

// 4. Render Blueprint
check("render.yaml defines backend service without competing frontend services", () => {
  const file = path.join(ROOT, 'render.yaml');
  const content = fs.readFileSync(file, 'utf8');
  if (!content.includes('dukaanmitra-os-enterprise')) throw new Error("Missing enterprise service definition");
  if (!content.includes('healthCheckPath: /api/v1/health')) throw new Error("Missing health check path");
  if (content.includes('dukaanmitra-mitraos-console') || content.includes('dukaanmitra-commercial-portal')) {
    throw new Error("render.yaml must not define competing frontend services (consolidated on Vercel Edge)");
  }
});

// 4b. Production Foreground Supervisor Guardrails
check("scripts/start-production.js runs as foreground PID 1 supervisor without detaching", () => {
  const file = path.join(ROOT, 'scripts', 'start-production.js');
  const content = fs.readFileSync(file, 'utf8');
  if (/\.unref\s*\(/.test(content)) {
    throw new Error("scripts/start-production.js must not call .unref()");
  }
  if (/detached\s*:\s*true/.test(content)) {
    throw new Error("scripts/start-production.js must not spawn children with detached: true");
  }
  if (/shell\s*:\s*true/.test(content)) {
    throw new Error("scripts/start-production.js must not use shell: true when spawning services");
  }
  if (!content.includes('SIGTERM') || !content.includes('SIGINT')) {
    throw new Error("scripts/start-production.js must handle SIGTERM and SIGINT");
  }
  if (!content.includes('process.env.PORT') || !content.includes('process.env.AI_BRAIN_PORT') || !content.includes('process.env.DUKAANMITRA_DB')) {
    throw new Error("scripts/start-production.js must read PORT, AI_BRAIN_PORT, and DUKAANMITRA_DB from environment variables");
  }
});

// 4c. Cloud Health Paths Match Registered Core Engine Port 3000 Routes
check("Cloud health check paths (Render, Railway) match a registered port 3000 Core Engine route", () => {
  const renderContent = fs.readFileSync(path.join(ROOT, 'render.yaml'), 'utf8');
  const renderMatch = renderContent.match(/healthCheckPath:\s*(\S+)/);
  if (!renderMatch) throw new Error("Could not extract healthCheckPath from render.yaml");

  const railwayJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'railway.json'), 'utf8'));
  const railwayJsonPath = railwayJson?.deploy?.healthcheckPath;
  if (!railwayJsonPath) throw new Error("Could not extract deploy.healthcheckPath from railway.json");

  const railwayToml = fs.readFileSync(path.join(ROOT, 'railway.toml'), 'utf8');
  const railwayTomlMatch = railwayToml.match(/healthcheckPath\s*=\s*["']([^"']+)["']/);
  if (!railwayTomlMatch) throw new Error("Could not extract healthcheckPath from railway.toml");

  const coreIndex = fs.readFileSync(path.join(ROOT, 'apps', 'core-engine', 'src', 'index.ts'), 'utf8');
  const appRoutes = fs.readFileSync(path.join(ROOT, 'apps', 'core-engine', 'src', 'api', 'routes', 'app.routes.ts'), 'utf8');

  const registeredRoutes = new Set();
  for (const m of coreIndex.matchAll(/app\.get\(\s*['"]([^'"]+)['"]/g)) {
    registeredRoutes.add(m[1]);
  }
  const appMountMatch = coreIndex.match(/app\.use\(\s*['"]([^'"]+)['"]\s*,\s*createAppRoutes\(/);
  const apiPrefix = appMountMatch ? appMountMatch[1].replace(/\/+$/, '') : '';
  for (const m of appRoutes.matchAll(/router\.get\(\s*['"]([^'"]+)['"]/g)) {
    const sub = m[1].startsWith('/') ? m[1] : `/${m[1]}`;
    registeredRoutes.add(`${apiPrefix}${sub}`);
  }

  const probes = [
    { source: 'render.yaml', route: renderMatch[1] },
    { source: 'railway.json', route: railwayJsonPath },
    { source: 'railway.toml', route: railwayTomlMatch[1] },
  ];

  for (const probe of probes) {
    if (!registeredRoutes.has(probe.route)) {
      throw new Error(
        `${probe.source} probes ${probe.route} on port 3000, but Core Engine only registers: ${[...registeredRoutes].join(', ')}`
      );
    }
  }
});

// 5. Multi-Service Composition & Wiring Guardrails
check("docker-compose.yml defines multi-service orchestration without wiring regressions", () => {
  const file = path.join(ROOT, 'docker-compose.yml');
  const content = fs.readFileSync(file, 'utf8');
  if (!content.includes('dukaanmitra-enterprise:')) throw new Error("Missing enterprise container");
  if (!content.includes('mitra-os-web:')) throw new Error("Missing mitra-os-web container");
  if (!content.includes('dukaan-in-next:')) throw new Error("Missing dukaan-in-next container");
  if (content.includes('npm install')) throw new Error("docker-compose.yml must not run npm install at container startup");

  if (/:\s*\/app\/apps\/ai-services\b/.test(content)) {
    throw new Error("docker-compose.yml must not mount a volume over /app/apps/ai-services");
  }
  if (!content.includes('DUKAANMITRA_DB=/app/data/dukaanmitra.db')) {
    throw new Error("docker-compose.yml must set DUKAANMITRA_DB=/app/data/dukaanmitra.db on dukaanmitra-enterprise");
  }
  if (!content.includes('OPENWA_URL=http://openwa-gateway:2785')) {
    throw new Error("docker-compose.yml must set OPENWA_URL=http://openwa-gateway:2785 on dukaanmitra-enterprise");
  }
  if (!content.includes('http://localhost:3000/api/v1/health') || !content.includes('http://localhost:8000/api/v1/health')) {
    throw new Error("docker-compose.yml healthcheck must probe /api/v1/health on both ports 3000 and 8000");
  }

  const internalHostPattern = /https?:\/\/(?:dukaanmitra-enterprise|openwa-gateway|mitra-os-web|dukaan-in-next)(?::\d+)?/i;
  for (const line of content.split(/\r?\n/)) {
    if (/(?:VITE_API_URL|NEXT_PUBLIC_API_URL)\s*[:=]/.test(line)) {
      if (internalHostPattern.test(line)) {
        throw new Error(`Browser-facing API URL must not use Docker-internal hostname: ${line.trim()}`);
      }
    }
  }
});

// 5b. Local Desktop Launcher Completeness
check("scripts/start-dev.js launches all five local services including web frontends", () => {
  const file = path.join(ROOT, 'scripts', 'start-dev.js');
  const content = fs.readFileSync(file, 'utf8');
  for (const serviceDir of ['core-engine', 'ai-services', 'whatsapp-gateway', 'mitra-os-web', 'dukaan-in-next']) {
    if (!content.includes(serviceDir)) {
      throw new Error(`scripts/start-dev.js is missing ${serviceDir}`);
    }
  }
});

// 5c. Production Compose Postgres & Nginx DNS Upstreams
check("infra/docker/docker-compose.prod.yml defines postgres with healthcheck and Nginx uses Compose DNS upstreams", () => {
  const prodComposeFile = path.join(ROOT, 'infra', 'docker', 'docker-compose.prod.yml');
  const prodCompose = fs.readFileSync(prodComposeFile, 'utf8');
  if (!prodCompose.includes('postgres:')) throw new Error("docker-compose.prod.yml must define a postgres service");
  if (!prodCompose.includes('postgres:16-alpine')) throw new Error("docker-compose.prod.yml must use postgres:16-alpine");
  if (!prodCompose.includes('pg_isready')) throw new Error("docker-compose.prod.yml postgres service must define a pg_isready healthcheck");
  if (!prodCompose.includes('condition: service_healthy')) throw new Error("core-engine must wait on postgres healthcheck");

  const nginxFile = path.join(ROOT, 'nginx', 'dukaanmitra.in.conf');
  const nginxConf = fs.readFileSync(nginxFile, 'utf8');
  if (!nginxConf.includes('server ai-services:8000')) throw new Error("nginx/dukaanmitra.in.conf must route ai-services via Compose DNS");
  if (!nginxConf.includes('server core-engine:3000')) throw new Error("nginx/dukaanmitra.in.conf must route core-engine via Compose DNS");
  if (!nginxConf.includes('server whatsapp-gateway:2785')) throw new Error("nginx/dukaanmitra.in.conf must route whatsapp-gateway via Compose DNS");
});

check("Core engine exposes /api/v1/health alongside /api/health", () => {
  const routesFile = path.join(ROOT, 'apps', 'core-engine', 'src', 'api', 'routes', 'app.routes.ts');
  const content = fs.readFileSync(routesFile, 'utf8');
  if (!content.includes("router.get('/health'")) throw new Error("Missing GET /health handler");
  if (!content.includes("router.get('/v1/health'")) throw new Error("Missing GET /v1/health handler");
});

// 6. WhatsApp Admin Dev Console
check("WhatsApp Admin Testing Console endpoints and HTML UI present", () => {
  const platFile = path.join(ROOT, 'apps', 'ai-services', 'dukaanmitra_platform.py');
  const platContent = fs.readFileSync(platFile, 'utf8');
  if (!platContent.includes('WhatsAppAdminDevConsoleService')) throw new Error("Missing WhatsAppAdminDevConsoleService");
  if (!platContent.includes('/api/v1/whatsapp/admin/simulate')) throw new Error("Missing admin simulation route");

  const htmlFile = path.join(ROOT, 'apps', 'ai-services', 'static', 'index.html');
  const htmlContent = fs.readFileSync(htmlFile, 'utf8');
  if (!htmlContent.includes('tab-whatsapp')) throw new Error("Missing tab-whatsapp container");
  if (!htmlContent.includes('executeWhatsAppDevMessage')) throw new Error("Missing executeWhatsAppDevMessage JS function");
});

// 7. ONDC Beckn Integration
check("ONDC Integration Beckn Protocol routes and service configured", () => {
  const ondcCoreFile = path.join(ROOT, 'apps', 'core-engine', 'src', 'core', 'integration', 'ondc.service.ts');
  if (!fs.existsSync(ondcCoreFile)) throw new Error("Missing ondc.service.ts in core-engine");
  const ondcPyFile = path.join(ROOT, 'apps', 'ai-services', 'ondc_network.py');
  if (!fs.existsSync(ondcPyFile)) throw new Error("Missing ondc_network.py in ai-services");
});

// 8. WhatsApp Munim Billing & Slip Generation
check("WhatsApp Munim Natural Language Billing & Slip Generators configured", () => {
  const munimFile = path.join(ROOT, 'apps', 'core-engine', 'src', 'core', 'agents', 'whatsapp-munim.agent.ts');
  if (!fs.existsSync(munimFile)) throw new Error("Missing whatsapp-munim.agent.ts");
  const content = fs.readFileSync(munimFile, 'utf8');
  if (!content.includes('generateInvoiceSlip')) throw new Error("Missing generateInvoiceSlip");
  if (!content.includes('generateReminderSlip')) throw new Error("Missing generateReminderSlip");
});

// 9. Tauri v2 Windows Desktop Installer & Release Pipeline
check("Tauri v2 Windows desktop project and Authenticode release workflow configured", () => {
  const tauriConfPath = path.join(ROOT, 'desktop', 'src-tauri', 'tauri.conf.json');
  if (!fs.existsSync(tauriConfPath)) throw new Error("Missing desktop/src-tauri/tauri.conf.json");
  const tauriConf = JSON.parse(fs.readFileSync(tauriConfPath, 'utf8'));
  if (!tauriConf.build || !String(tauriConf.build.frontendDist || '').includes('apps/mitra-os-web/dist')) {
    throw new Error("Tauri frontendDist must point to apps/mitra-os-web/dist");
  }
  const webviewMode = tauriConf.bundle && tauriConf.bundle.windows && tauriConf.bundle.windows.webviewInstallMode;
  if (!webviewMode || !webviewMode.type) {
    throw new Error("Missing Windows WebView2 webviewInstallMode in tauri.conf.json");
  }

  const cargoPath = path.join(ROOT, 'desktop', 'src-tauri', 'Cargo.toml');
  if (!fs.existsSync(cargoPath)) throw new Error("Missing desktop/src-tauri/Cargo.toml");

  const winWorkflow = path.join(ROOT, '.github', 'workflows', 'desktop-windows.yml');
  if (!fs.existsSync(winWorkflow)) throw new Error("Missing .github/workflows/desktop-windows.yml");
  const wfContent = fs.readFileSync(winWorkflow, 'utf8');
  if (!wfContent.includes('windows-latest')) throw new Error("desktop-windows.yml must run on windows-latest");
  if (!wfContent.includes('signtool.exe')) throw new Error("desktop-windows.yml missing Authenticode signtool step");
  if (!wfContent.includes('.sha256')) throw new Error("desktop-windows.yml missing SHA-256 checksum output");
});

// 10. Groq Llama-3.3-70b Provider Configuration
check("Groq Llama-3.3-70b provider registered in AI sandbox", () => {
  const groqFile = path.join(ROOT, 'apps', 'ai-services', 'sandbox', 'providers', 'groq.py');
  if (!fs.existsSync(groqFile)) throw new Error("Missing apps/ai-services/sandbox/providers/groq.py");
  const configContent = fs.readFileSync(path.join(ROOT, 'apps', 'ai-services', 'sandbox', 'config.py'), 'utf8');
  if (!configContent.includes('llama-3.3-70b-versatile')) throw new Error("Missing llama-3.3-70b-versatile default in config.py");
  const factoryContent = fs.readFileSync(path.join(ROOT, 'apps', 'ai-services', 'sandbox', 'providers', 'factory.py'), 'utf8');
  if (!factoryContent.includes('GroqModel')) throw new Error("Missing GroqModel registration in factory.py");
});

// 11. Versioned n8n Workflows & HMAC Webhook Contract Suite
check("Versioned n8n workflows, payload schema, and CI contract suite configured", () => {
  const schemaPath = path.join(ROOT, 'workflows', 'n8n', 'schemas', 'ai-recommendation-webhook.v1.schema.json');
  if (!fs.existsSync(schemaPath)) throw new Error("Missing n8n webhook v1 JSON Schema");
  const wfPath = path.join(ROOT, 'workflows', 'n8n', 'v1', 'ai-recommendation-dispatch.workflow.json');
  if (!fs.existsSync(wfPath)) throw new Error("Missing versioned n8n dispatch workflow JSON");
  const nodeValidator = path.join(ROOT, 'scripts', 'validate-n8n-contracts.js');
  if (!fs.existsSync(nodeValidator)) throw new Error("Missing scripts/validate-n8n-contracts.js");
  const pyContractTests = path.join(ROOT, 'apps', 'ai-services', 'tests', 'test_groq_and_n8n_contracts.py');
  if (!fs.existsSync(pyContractTests)) throw new Error("Missing apps/ai-services/tests/test_groq_and_n8n_contracts.py");
  const ciContent = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci-cd.yml'), 'utf8');
  if (!ciContent.includes('ai-n8n-contracts')) throw new Error("Missing ai-n8n-contracts job in ci-cd.yml");
});

console.log("\n--------------------------------------------------------------");
if (hasErrors) {
  console.error("❌ Validation FAILED with errors!");
  process.exit(1);
} else {
  console.log("✅ All deployment configurations & WhatsApp Dev Console verified 100% PASSING!");
  process.exit(0);
}
