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

console.log("=== DukaanMitra-OS Multi-Platform Deployment & Dev Console Validator ===\n");

// 1. GitHub Actions CI/CD
check("GitHub Actions CI/CD Workflow exists and is configured", () => {
  const file = path.join(ROOT, '.github', 'workflows', 'ci-cd.yml');
  if (!fs.existsSync(file)) throw new Error("ci-cd.yml not found");
  const content = fs.readFileSync(file, 'utf8');
  if (!content.includes('actions/checkout@v4')) throw new Error("Missing checkout action");
  if (!content.includes('npm test')) throw new Error("Missing npm test execution");
});

// 2. Vercel Configuration
check("Root vercel.json is valid JSON with proxy rewrites", () => {
  const file = path.join(ROOT, 'vercel.json');
  const json = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!json.rewrites || json.rewrites.length === 0) throw new Error("Missing rewrites in root vercel.json");
});

check("apps/mitra-os-web/vercel.json is valid Vite SPA configuration", () => {
  const file = path.join(ROOT, 'apps', 'mitra-os-web', 'vercel.json');
  const json = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (json.framework !== 'vite') throw new Error("Expected vite framework");
});

check("apps/dukaan-in-next/vercel.json is valid Next.js configuration", () => {
  const file = path.join(ROOT, 'apps', 'dukaan-in-next', 'vercel.json');
  const json = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (json.framework !== 'nextjs') throw new Error("Expected nextjs framework");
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
check("render.yaml defines services and persistent disks", () => {
  const file = path.join(ROOT, 'render.yaml');
  const content = fs.readFileSync(file, 'utf8');
  if (!content.includes('dukaanmitra-os-enterprise')) throw new Error("Missing enterprise service definition");
  if (!content.includes('healthCheckPath: /api/v1/health')) throw new Error("Missing health check path");
});

// 5. Multi-Service Composition & Container Supervisor Checks
check("docker-compose.yml defines multi-service orchestration without runtime installs or source-masking mounts", () => {
  const file = path.join(ROOT, 'docker-compose.yml');
  const content = fs.readFileSync(file, 'utf8');
  if (!content.includes('dukaanmitra-enterprise:')) throw new Error("Missing enterprise container");
  if (!content.includes('mitra-os-web:')) throw new Error("Missing mitra-os-web container");
  if (!content.includes('dukaan-in-next:')) throw new Error("Missing dukaan-in-next container");
  if (content.includes('npm install')) throw new Error("docker-compose.yml must not run npm install at container startup");
  if (content.includes(':/app/apps/ai-services')) throw new Error("docker-compose.yml must not mask /app/apps/ai-services with a volume mount");
  if (!content.includes('DUKAANMITRA_DB=/app/data/dukaanmitra.db')) throw new Error("Missing DUKAANMITRA_DB=/app/data/dukaanmitra.db environment variable");
  if (!content.includes('http://localhost:3000/api/v1/health') || !content.includes('http://localhost:8000/api/v1/health')) {
    throw new Error("docker-compose.yml healthcheck must probe /api/v1/health on both ports 3000 and 8000");
  }
});

check("scripts/start-production.js supervises child services in the foreground", () => {
  const file = path.join(ROOT, 'scripts', 'start-production.js');
  const content = fs.readFileSync(file, 'utf8');
  if (content.includes('detached: true')) throw new Error("start-production.js must not spawn detached daemons");
  if (content.includes('unref()')) throw new Error("start-production.js must not call unref() on child processes");
  if (content.includes('shell: true')) throw new Error("start-production.js must not use shell: true when spawning services");
  if (!content.includes('SIGTERM') || !content.includes('SIGINT')) throw new Error("start-production.js must handle SIGTERM and SIGINT");
  if (!content.includes('process.env.PORT') || !content.includes('process.env.AI_BRAIN_PORT') || !content.includes('process.env.DUKAANMITRA_DB')) {
    throw new Error("start-production.js must read PORT, AI_BRAIN_PORT, and DUKAANMITRA_DB from environment variables");
  }
});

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

console.log("\n--------------------------------------------------------------");
if (hasErrors) {
  console.error("❌ Validation FAILED with errors!");
  process.exit(1);
} else {
  console.log("✅ All deployment configurations & WhatsApp Dev Console verified 100% PASSING!");
  process.exit(0);
}
