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

console.log('=== DukaanMitra-OS Consolidated Vercel & Cloud Run Deployment Validator ===\n');

// 1. GitHub Actions CI/CD & Unified Release Pipeline
check('GitHub Actions CI/CD Workflow exists and is configured', () => {
  const file = path.join(ROOT, '.github', 'workflows', 'ci-cd.yml');
  if (!fs.existsSync(file)) throw new Error('ci-cd.yml not found');
  const content = fs.readFileSync(file, 'utf8');
  if (!/actions\/checkout@[0-9a-f]{40}\b/.test(content)) throw new Error('Missing SHA-pinned checkout action');
  if (!content.includes('npm test')) throw new Error('Missing npm test execution');
  if (content.includes(':latest')) throw new Error('ci-cd.yml must not reference mutable :latest tags');
  if (content.includes('gcr.io')) throw new Error('ci-cd.yml must not reference legacy gcr.io');
});

check('Unified Release Workflow (release.yml) uses WIF, Artifact Registry, @sha256 digests, staging/production gates, smoke tests & rollback', () => {
  const file = path.join(ROOT, '.github', 'workflows', 'release.yml');
  if (!fs.existsSync(file)) throw new Error('release.yml not found');
  const content = fs.readFileSync(file, 'utf8');
  if (!/google-github-actions\/auth@[0-9a-f]{40}\b/.test(content)) throw new Error('Missing SHA-pinned Workload Identity Federation auth');
  if (!content.includes('workload_identity_provider')) throw new Error('Missing workload_identity_provider');
  if (!content.includes('asia-south1-docker.pkg.dev')) throw new Error('Missing asia-south1 Artifact Registry');
  if (!content.includes('asia-south1')) throw new Error('Missing asia-south1 Cloud Run region');
  if (!content.includes('outputs.digest')) throw new Error('Missing immutable @sha256 digest capture');
  if (!content.includes('--no-traffic')) throw new Error('Missing zero-traffic Cloud Run staging/canary deploy');
  if (!content.includes('name: staging')) throw new Error('Missing staging environment gate');
  if (!content.includes('name: production')) throw new Error('Missing production environment gate');
  if (!content.includes('node scripts/smoke-test.js')) throw new Error('Missing automated smoke-test execution');
  if (!content.includes('node scripts/rollback-release.js')) throw new Error('Missing automated rollback execution');
  if (content.includes('gcr.io')) throw new Error('release.yml must not reference legacy gcr.io');
  if (content.includes(':latest')) throw new Error('release.yml must not push mutable :latest tags');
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

// 2. Consolidated Vercel Configuration
check('Root vercel.json is valid JSON with proxy rewrites and www 301 redirect', () => {
  const file = path.join(ROOT, 'vercel.json');
  const json = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!json.rewrites || json.rewrites.length === 0) throw new Error('Missing rewrites in root vercel.json');
  assertCanonicalWwwRedirect(json, 'root vercel.json');
});

check('apps/mitra-os-web/vercel.json is valid Vite SPA configuration with www 301 redirect', () => {
  const file = path.join(ROOT, 'apps', 'mitra-os-web', 'vercel.json');
  const json = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (json.framework !== 'vite') throw new Error('Expected vite framework');
  assertCanonicalWwwRedirect(json, 'apps/mitra-os-web/vercel.json');
});

check('apps/dukaan-in-next/vercel.json is valid Next.js configuration', () => {
  const file = path.join(ROOT, 'apps', 'dukaan-in-next', 'vercel.json');
  const json = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (json.framework !== 'nextjs') throw new Error('Expected nextjs framework');
});

check('No CNAME files claim dukaanmitra.in', () => {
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

check('Nginx config is restricted to backend subdomains (api & whatsapp) with apex CORS', () => {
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

// 3. Consolidated Google Cloud Run & Artifact Registry IaC
check('infra/terraform/main.tf defines Artifact Registry and all 3 Cloud Run services in asia-south1 with digest pinning', () => {
  const file = path.join(ROOT, 'infra', 'terraform', 'main.tf');
  if (!fs.existsSync(file)) throw new Error('infra/terraform/main.tf not found');
  const content = fs.readFileSync(file, 'utf8');
  if (!content.includes('google_artifact_registry_repository')) throw new Error('Missing Artifact Registry repository');
  if (!content.includes('asia-south1')) throw new Error('Missing asia-south1 region');
  if (!content.includes('resource "google_cloud_run_v2_service" "core_engine"')) throw new Error('Missing core_engine Cloud Run service');
  if (!content.includes('resource "google_cloud_run_v2_service" "ai_services"')) throw new Error('Missing ai_services Cloud Run service');
  if (!content.includes('resource "google_cloud_run_v2_service" "whatsapp_gateway"')) throw new Error('Missing whatsapp_gateway Cloud Run service');
  if (!content.includes('sha256:')) throw new Error('Missing @sha256 digest pinning');
  if (content.includes('gcr.io')) throw new Error('Terraform must not reference legacy gcr.io');
  if (content.includes(':latest')) throw new Error('Terraform must not reference mutable :latest tags');
});

check('apps/core-engine/cloudbuild.yaml uses Artifact Registry, @sha256 digest, and zero-traffic health check', () => {
  const file = path.join(ROOT, 'apps', 'core-engine', 'cloudbuild.yaml');
  if (!fs.existsSync(file)) throw new Error('apps/core-engine/cloudbuild.yaml not found');
  const content = fs.readFileSync(file, 'utf8');
  if (!content.includes('asia-south1')) throw new Error('Missing asia-south1 region');
  if (!content.includes('-docker.pkg.dev')) throw new Error('Missing Artifact Registry target');
  if (!content.includes('--no-traffic')) throw new Error('Missing --no-traffic deploy flag');
  if (!content.includes('/api/v1/health')) throw new Error('Missing /api/v1/health smoke check');
  if (content.includes('gcr.io')) throw new Error('cloudbuild.yaml must not reference legacy gcr.io');
});

// 4. Smoke Test & Automated Rollback Scripts
check('Smoke-test and automated rollback scripts exist', () => {
  const smokeFile = path.join(ROOT, 'scripts', 'smoke-test.js');
  const rollbackFile = path.join(ROOT, 'scripts', 'rollback-release.js');
  if (!fs.existsSync(smokeFile)) throw new Error('Missing scripts/smoke-test.js');
  if (!fs.existsSync(rollbackFile)) throw new Error('Missing scripts/rollback-release.js');
});

// 4b. Production Foreground Supervisor Guardrails
check('scripts/start-production.js runs as foreground PID 1 supervisor without detaching', () => {
  const file = path.join(ROOT, 'scripts', 'start-production.js');
  const content = fs.readFileSync(file, 'utf8');
  if (/\.unref\s*\(/.test(content)) {
    throw new Error('scripts/start-production.js must not call .unref()');
  }
  if (/detached\s*:\s*true/.test(content)) {
    throw new Error('scripts/start-production.js must not spawn children with detached: true');
  }
  if (/shell\s*:\s*true/.test(content)) {
    throw new Error("scripts/start-production.js must not use shell: true when spawning services");
  }
  if (!content.includes('SIGTERM') || !content.includes('SIGINT')) {
    throw new Error('scripts/start-production.js must handle SIGTERM and SIGINT');
  }
  if (!content.includes('process.env.PORT') || !content.includes('process.env.AI_BRAIN_PORT') || !content.includes('process.env.DUKAANMITRA_DB')) {
    throw new Error('scripts/start-production.js must read PORT, AI_BRAIN_PORT, and DUKAANMITRA_DB from environment variables');
  }
});

// 4c. Cloud Run Health Paths Match Registered Core Engine Port 3000 Routes
check('Cloud Run health check paths match a registered port 3000 Core Engine route', () => {
  const tfContent = fs.readFileSync(path.join(ROOT, 'infra', 'terraform', 'main.tf'), 'utf8');
  const cloudBuildContent = fs.readFileSync(path.join(ROOT, 'apps', 'core-engine', 'cloudbuild.yaml'), 'utf8');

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

  const probes = [];
  if (tfContent.includes('path = "/api/v1/health"')) {
    probes.push({ source: 'infra/terraform/main.tf', route: '/api/v1/health' });
  }
  if (cloudBuildContent.includes('/api/v1/health')) {
    probes.push({ source: 'apps/core-engine/cloudbuild.yaml', route: '/api/v1/health' });
  }
  if (probes.length === 0) {
    throw new Error('Could not find /api/v1/health probe in Cloud Run Terraform or Cloud Build config');
  }

  for (const probe of probes) {
    if (!registeredRoutes.has(probe.route)) {
      throw new Error(
        `${probe.source} probes ${probe.route} on port 3000, but Core Engine only registers: ${[...registeredRoutes].join(', ')}`
      );
    }
  }
});

// 5. Retired Platform Manifests Must Be Absent
check('Retired platform manifests (Render, Railway, GitHub Pages, Firebase App Hosting, K8s) are removed', () => {
  const retiredFiles = [
    'render.yaml',
    'railway.json',
    'railway.toml',
    'Procfile',
    path.join('apps', 'dukaan-in-next', 'apphosting.yaml'),
    path.join('infra', 'k8s', 'deployment.yaml'),
    path.join('.github', 'workflows', 'nextjs.yml'),
    path.join('.github', 'workflows', 'deploy-mitra-os-web.yml'),
    path.join('.github', 'workflows', 'deploy.yml'),
  ];
  const remaining = retiredFiles.filter((rel) => fs.existsSync(path.join(ROOT, rel)));
  if (remaining.length > 0) {
    throw new Error(`Retired deployment files still present: ${remaining.join(', ')}`);
  }
});

// 6. Multi-Service Composition & Wiring Guardrails
check('docker-compose.yml defines multi-service orchestration without wiring regressions', () => {
  const file = path.join(ROOT, 'docker-compose.yml');
  const content = fs.readFileSync(file, 'utf8');
  if (!content.includes('dukaanmitra-enterprise:')) throw new Error('Missing enterprise container');
  if (!content.includes('mitra-os-web:')) throw new Error('Missing mitra-os-web container');
  if (!content.includes('dukaan-in-next:')) throw new Error('Missing dukaan-in-next container');
  if (content.includes('npm install')) throw new Error('docker-compose.yml must not run npm install at container startup');

  if (/:\s*\/app\/apps\/ai-services\b/.test(content)) {
    throw new Error('docker-compose.yml must not mount a volume over /app/apps/ai-services');
  }
  if (!content.includes('DUKAANMITRA_DB=/app/data/dukaanmitra.db')) {
    throw new Error('docker-compose.yml must set DUKAANMITRA_DB=/app/data/dukaanmitra.db on dukaanmitra-enterprise');
  }
  if (!content.includes('OPENWA_URL=http://openwa-gateway:2785')) {
    throw new Error('docker-compose.yml must set OPENWA_URL=http://openwa-gateway:2785 on dukaanmitra-enterprise');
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

// 6b. Local Desktop Launcher Completeness
check('scripts/start-dev.js launches all five local services including web frontends', () => {
  const file = path.join(ROOT, 'scripts', 'start-dev.js');
  const content = fs.readFileSync(file, 'utf8');
  for (const serviceDir of ['core-engine', 'ai-services', 'whatsapp-gateway', 'mitra-os-web', 'dukaan-in-next']) {
    if (!content.includes(serviceDir)) {
      throw new Error(`scripts/start-dev.js is missing ${serviceDir}`);
    }
  }
});

// 6c. Production Compose Postgres & Nginx DNS Upstreams
check('infra/docker/docker-compose.prod.yml defines postgres with healthcheck and Nginx uses Compose DNS upstreams', () => {
  const prodComposeFile = path.join(ROOT, 'infra', 'docker', 'docker-compose.prod.yml');
  const prodCompose = fs.readFileSync(prodComposeFile, 'utf8');
  if (!prodCompose.includes('postgres:')) throw new Error('docker-compose.prod.yml must define a postgres service');
  if (!prodCompose.includes('postgres:16-alpine')) throw new Error('docker-compose.prod.yml must use postgres:16-alpine');
  if (!prodCompose.includes('pg_isready')) throw new Error('docker-compose.prod.yml postgres service must define a pg_isready healthcheck');
  if (!prodCompose.includes('condition: service_healthy')) throw new Error('core-engine must wait on postgres healthcheck');

  const nginxFile = path.join(ROOT, 'nginx', 'dukaanmitra.in.conf');
  const nginxConf = fs.readFileSync(nginxFile, 'utf8');
  if (!nginxConf.includes('server ai-services:8000')) throw new Error('nginx/dukaanmitra.in.conf must route ai-services via Compose DNS');
  if (!nginxConf.includes('server core-engine:3000')) throw new Error('nginx/dukaanmitra.in.conf must route core-engine via Compose DNS');
  if (!nginxConf.includes('server whatsapp-gateway:2785')) throw new Error('nginx/dukaanmitra.in.conf must route whatsapp-gateway via Compose DNS');
});

check('Core engine exposes /api/v1/health alongside /api/health', () => {
  const routesFile = path.join(ROOT, 'apps', 'core-engine', 'src', 'api', 'routes', 'app.routes.ts');
  const content = fs.readFileSync(routesFile, 'utf8');
  if (!content.includes("router.get('/health'")) throw new Error('Missing GET /health handler');
  if (!content.includes("router.get('/v1/health'")) throw new Error('Missing GET /v1/health handler');
});

// 7. WhatsApp Admin Dev Console
check('WhatsApp Admin Testing Console endpoints and HTML UI present', () => {
  const platFile = path.join(ROOT, 'apps', 'ai-services', 'dukaanmitra_platform.py');
  const platContent = fs.readFileSync(platFile, 'utf8');
  if (!platContent.includes('WhatsAppAdminDevConsoleService')) throw new Error('Missing WhatsAppAdminDevConsoleService');
  if (!platContent.includes('/api/v1/whatsapp/admin/simulate')) throw new Error('Missing admin simulation route');

  const htmlFile = path.join(ROOT, 'apps', 'ai-services', 'static', 'index.html');
  const htmlContent = fs.readFileSync(htmlFile, 'utf8');
  if (!htmlContent.includes('tab-whatsapp')) throw new Error('Missing tab-whatsapp container');
  if (!htmlContent.includes('executeWhatsAppDevMessage')) throw new Error('Missing executeWhatsAppDevMessage JS function');
});

// 8. ONDC Beckn Integration
check('ONDC Integration Beckn Protocol routes and service configured', () => {
  const ondcCoreFile = path.join(ROOT, 'apps', 'core-engine', 'src', 'core', 'integration', 'ondc.service.ts');
  if (!fs.existsSync(ondcCoreFile)) throw new Error('Missing ondc.service.ts in core-engine');
  const ondcPyFile = path.join(ROOT, 'apps', 'ai-services', 'ondc_network.py');
  if (!fs.existsSync(ondcPyFile)) throw new Error('Missing ondc_network.py in ai-services');
});

// 9. WhatsApp Munim Billing & Slip Generation
check('WhatsApp Munim Natural Language Billing & Slip Generators configured', () => {
  const munimFile = path.join(ROOT, 'apps', 'core-engine', 'src', 'core', 'agents', 'whatsapp-munim.agent.ts');
  if (!fs.existsSync(munimFile)) throw new Error('Missing whatsapp-munim.agent.ts');
  const content = fs.readFileSync(munimFile, 'utf8');
  if (!content.includes('generateInvoiceSlip')) throw new Error('Missing generateInvoiceSlip');
  if (!content.includes('generateReminderSlip')) throw new Error('Missing generateReminderSlip');
});

// 10. Tauri v2 Windows Desktop Installer & Release Pipeline
check('Tauri v2 Windows desktop project and Authenticode release workflow configured', () => {
  const tauriConfPath = path.join(ROOT, 'desktop', 'src-tauri', 'tauri.conf.json');
  if (!fs.existsSync(tauriConfPath)) throw new Error('Missing desktop/src-tauri/tauri.conf.json');
  const tauriConf = JSON.parse(fs.readFileSync(tauriConfPath, 'utf8'));
  if (!tauriConf.build || !String(tauriConf.build.frontendDist || '').includes('apps/mitra-os-web/dist')) {
    throw new Error('Tauri frontendDist must point to apps/mitra-os-web/dist');
  }
  const webviewMode = tauriConf.bundle && tauriConf.bundle.windows && tauriConf.bundle.windows.webviewInstallMode;
  if (!webviewMode || !webviewMode.type) {
    throw new Error('Missing Windows WebView2 webviewInstallMode in tauri.conf.json');
  }

  const cargoPath = path.join(ROOT, 'desktop', 'src-tauri', 'Cargo.toml');
  if (!fs.existsSync(cargoPath)) throw new Error('Missing desktop/src-tauri/Cargo.toml');

  const winWorkflow = path.join(ROOT, '.github', 'workflows', 'desktop-windows.yml');
  if (!fs.existsSync(winWorkflow)) throw new Error('Missing .github/workflows/desktop-windows.yml');
  const wfContent = fs.readFileSync(winWorkflow, 'utf8');
  if (!wfContent.includes('windows-latest')) throw new Error('desktop-windows.yml must run on windows-latest');
  if (!wfContent.includes('signtool.exe')) throw new Error('desktop-windows.yml missing Authenticode signtool step');
  if (!wfContent.includes('.sha256')) throw new Error('desktop-windows.yml missing SHA-256 checksum output');
});

// 11. Groq Llama-3.3-70b Provider Configuration
check('Groq Llama-3.3-70b provider registered in AI sandbox', () => {
  const groqFile = path.join(ROOT, 'apps', 'ai-services', 'sandbox', 'providers', 'groq.py');
  if (!fs.existsSync(groqFile)) throw new Error('Missing apps/ai-services/sandbox/providers/groq.py');
  const configContent = fs.readFileSync(path.join(ROOT, 'apps', 'ai-services', 'sandbox', 'config.py'), 'utf8');
  if (!configContent.includes('llama-3.3-70b-versatile')) throw new Error('Missing llama-3.3-70b-versatile default in config.py');
  const factoryContent = fs.readFileSync(path.join(ROOT, 'apps', 'ai-services', 'sandbox', 'providers', 'factory.py'), 'utf8');
  if (!factoryContent.includes('GroqModel')) throw new Error('Missing GroqModel registration in factory.py');
});

// 12. Versioned n8n Workflows & HMAC Webhook Contract Suite
check('Versioned n8n workflows, payload schema, and CI contract suite configured', () => {
  const schemaPath = path.join(ROOT, 'workflows', 'n8n', 'schemas', 'ai-recommendation-webhook.v1.schema.json');
  if (!fs.existsSync(schemaPath)) throw new Error('Missing n8n webhook v1 JSON Schema');
  const wfPath = path.join(ROOT, 'workflows', 'n8n', 'v1', 'ai-recommendation-dispatch.workflow.json');
  if (!fs.existsSync(wfPath)) throw new Error('Missing versioned n8n dispatch workflow JSON');
  const nodeValidator = path.join(ROOT, 'scripts', 'validate-n8n-contracts.js');
  if (!fs.existsSync(nodeValidator)) throw new Error('Missing scripts/validate-n8n-contracts.js');
  const pyContractTests = path.join(ROOT, 'apps', 'ai-services', 'tests', 'test_groq_and_n8n_contracts.py');
  if (!fs.existsSync(pyContractTests)) throw new Error('Missing apps/ai-services/tests/test_groq_and_n8n_contracts.py');
  const ciContent = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci-cd.yml'), 'utf8');
  if (!ciContent.includes('ai-n8n-contracts')) throw new Error('Missing ai-n8n-contracts job in ci-cd.yml');
});

console.log('\n--------------------------------------------------------------');
if (hasErrors) {
  console.error('❌ Validation FAILED with errors!');
  process.exit(1);
} else {
  console.log('✅ All consolidated Vercel & Cloud Run deployment configurations verified 100% PASSING!');
  process.exit(0);
}
