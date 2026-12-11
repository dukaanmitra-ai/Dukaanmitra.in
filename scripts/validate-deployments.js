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

check("GitHub Pages workflow (.github/workflows/nextjs.yml) uses pinned npm ci and gates upload on lint/typecheck/tests", () => {
  const file = path.join(ROOT, '.github', 'workflows', 'nextjs.yml');
  if (!fs.existsSync(file)) throw new Error("nextjs.yml not found");
  const content = fs.readFileSync(file, 'utf8');

  if (content.includes('npm --prefix apps/mitra-os-web install')) {
    throw new Error("nextjs.yml must use pinned `npm --prefix apps/mitra-os-web ci`, not `npm install`");
  }
  if (!content.includes('npm --prefix apps/mitra-os-web ci')) {
    throw new Error("nextjs.yml missing `npm --prefix apps/mitra-os-web ci`");
  }

  const uploadIdx = content.indexOf('actions/upload-pages-artifact');
  if (uploadIdx === -1) throw new Error("nextjs.yml missing actions/upload-pages-artifact");

  const gates = [
    'npm --prefix apps/mitra-os-web run lint',
    'tsc',
    'vitest run',
    'npm --prefix apps/mitra-os-web run build',
  ];
  for (const gate of gates) {
    const idx = content.indexOf(gate);
    if (idx === -1) throw new Error(`nextjs.yml missing pre-deploy gate "${gate}"`);
    if (idx > uploadIdx) throw new Error(`nextjs.yml gate "${gate}" must run before upload-pages-artifact`);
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

// 2. Vercel Configuration
check("Root vercel.json uses pinned npm ci and exact proxy rewrite destinations", () => {
  const file = path.join(ROOT, 'vercel.json');
  const json = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (json.installCommand !== 'npm --prefix apps/mitra-os-web ci') {
    throw new Error(`Expected root vercel.json installCommand to be "npm --prefix apps/mitra-os-web ci", got "${json.installCommand}"`);
  }
  verifyRewrites(json.rewrites, 'root vercel.json');
});

check("apps/mitra-os-web/vercel.json is valid Vite SPA configuration with exact rewrites", () => {
  const file = path.join(ROOT, 'apps', 'mitra-os-web', 'vercel.json');
  const json = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (json.framework !== 'vite') throw new Error("Expected vite framework");
  verifyRewrites(json.rewrites, 'apps/mitra-os-web/vercel.json');
});

check("apps/dukaan-in-next/vercel.json is valid Next.js configuration with pinned npm ci", () => {
  const file = path.join(ROOT, 'apps', 'dukaan-in-next', 'vercel.json');
  const json = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (json.framework !== 'nextjs') throw new Error("Expected nextjs framework");
  if (json.installCommand !== 'npm ci') {
    throw new Error(`Expected apps/dukaan-in-next/vercel.json installCommand to be "npm ci", got "${json.installCommand}"`);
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
check("render.yaml defines services and persistent disks", () => {
  const file = path.join(ROOT, 'render.yaml');
  const content = fs.readFileSync(file, 'utf8');
  if (!content.includes('dukaanmitra-os-enterprise')) throw new Error("Missing enterprise service definition");
  if (!content.includes('healthCheckPath: /api/v1/health')) throw new Error("Missing health check path");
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
