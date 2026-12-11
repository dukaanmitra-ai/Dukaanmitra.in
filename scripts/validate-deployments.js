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
check("Root vercel.json is valid JSON with proxy rewrites and www 301 redirect", () => {
  const file = path.join(ROOT, 'vercel.json');
  const json = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!json.rewrites || json.rewrites.length === 0) throw new Error("Missing rewrites in root vercel.json");
  assertCanonicalWwwRedirect(json, 'root vercel.json');
});

check("apps/mitra-os-web/vercel.json is valid Vite SPA configuration with www 301 redirect", () => {
  const file = path.join(ROOT, 'apps', 'mitra-os-web', 'vercel.json');
  const json = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (json.framework !== 'vite') throw new Error("Expected vite framework");
  assertCanonicalWwwRedirect(json, 'apps/mitra-os-web/vercel.json');
});

check("apps/dukaan-in-next/vercel.json is valid Next.js configuration", () => {
  const file = path.join(ROOT, 'apps', 'dukaan-in-next', 'vercel.json');
  const json = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (json.framework !== 'nextjs') throw new Error("Expected nextjs framework");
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

// 5. Multi-Service Composition
check("docker-compose.yml defines multi-service orchestration", () => {
  const file = path.join(ROOT, 'docker-compose.yml');
  const content = fs.readFileSync(file, 'utf8');
  if (!content.includes('dukaanmitra-enterprise:')) throw new Error("Missing enterprise container");
  if (!content.includes('mitra-os-web:')) throw new Error("Missing mitra-os-web container");
  if (!content.includes('dukaan-in-next:')) throw new Error("Missing dukaan-in-next container");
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
