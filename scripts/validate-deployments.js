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
  if (!content.includes('actions/checkout@v4')) throw new Error('Missing checkout action');
  if (!content.includes('npm test')) throw new Error('Missing npm test execution');
  if (content.includes(':latest')) throw new Error('ci-cd.yml must not reference mutable :latest tags');
  if (content.includes('gcr.io')) throw new Error('ci-cd.yml must not reference legacy gcr.io');
});

check('Unified Release Workflow (release.yml) uses WIF, Artifact Registry, @sha256 digests, staging/production gates, smoke tests & rollback', () => {
  const file = path.join(ROOT, '.github', 'workflows', 'release.yml');
  if (!fs.existsSync(file)) throw new Error('release.yml not found');
  const content = fs.readFileSync(file, 'utf8');
  if (!content.includes('google-github-actions/auth@v2')) throw new Error('Missing Workload Identity Federation auth');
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

// 2. Consolidated Vercel Configuration
check('Root vercel.json is valid JSON with proxy rewrites', () => {
  const file = path.join(ROOT, 'vercel.json');
  const json = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!json.rewrites || json.rewrites.length === 0) throw new Error('Missing rewrites in root vercel.json');
});

check('apps/mitra-os-web/vercel.json is valid Vite SPA configuration', () => {
  const file = path.join(ROOT, 'apps', 'mitra-os-web', 'vercel.json');
  const json = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (json.framework !== 'vite') throw new Error('Expected vite framework');
});

check('apps/dukaan-in-next/vercel.json is valid Next.js configuration', () => {
  const file = path.join(ROOT, 'apps', 'dukaan-in-next', 'vercel.json');
  const json = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (json.framework !== 'nextjs') throw new Error('Expected nextjs framework');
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
  if (!content.includes('SIGTERM') || !content.includes('SIGINT')) {
    throw new Error('scripts/start-production.js must handle SIGTERM and SIGINT');
  }
  if (!content.includes('DUKAANMITRA_DB')) {
    throw new Error('scripts/start-production.js must configure DUKAANMITRA_DB');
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

  if (/:\s*\/app\/apps\/ai-services\b/.test(content)) {
    throw new Error('docker-compose.yml must not mount a volume over /app/apps/ai-services');
  }
  if (!content.includes('DUKAANMITRA_DB=/app/data/dukaanmitra.db')) {
    throw new Error('docker-compose.yml must set DUKAANMITRA_DB=/app/data/dukaanmitra.db on dukaanmitra-enterprise');
  }
  if (!content.includes('OPENWA_URL=http://openwa-gateway:2785')) {
    throw new Error('docker-compose.yml must set OPENWA_URL=http://openwa-gateway:2785 on dukaanmitra-enterprise');
  }

  const internalHostPattern = /https?:\/\/(?:dukaanmitra-enterprise|openwa-gateway|mitra-os-web|dukaan-in-next)(?::\d+)?/i;
  for (const line of content.split(/\r?\n/)) {
    if (/(?:VITE_API_URL|NEXT_PUBLIC_API_URL)\s*=/.test(line)) {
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

console.log('\n--------------------------------------------------------------');
if (hasErrors) {
  console.error('❌ Validation FAILED with errors!');
  process.exit(1);
} else {
  console.log('✅ All consolidated Vercel & Cloud Run deployment configurations verified 100% PASSING!');
  process.exit(0);
}
