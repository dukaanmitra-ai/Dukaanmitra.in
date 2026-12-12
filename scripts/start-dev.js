const { spawn, execSync } = require('child_process');
const path = require('path');

const args = new Set(process.argv.slice(2));
const allowDevLauncher =
  args.has('--allow-dev-launcher') || process.env.DUKAANMITRA_DEV_LAUNCHER === '1';

if (args.has('--help') || args.has('-h')) {
  console.log('DukaanMitra Local Developer Launcher (dev-only)');
  console.log('Usage: node scripts/start-dev.js [--allow-dev-launcher]');
  console.log('End-user desktop machines should use: npm run desktop:shell');
  process.exit(0);
}

if (
  !allowDevLauncher &&
  (process.env.NODE_ENV === 'production' || process.env.DUKAANMITRA_CLIENT_MODE === 'desktop')
) {
  console.error(
    '[BLOCKED] scripts/start-dev.js is a local developer launcher that spawns local microservices.'
  );
  console.error(
    'End-user desktop machines must use the desktop shell target instead: npm run desktop:shell'
  );
  process.exit(1);
}

const rootDir = path.resolve(__dirname, '..');
const coreDir = path.join(rootDir, 'apps', 'core-engine');
const aiDir = path.join(rootDir, 'apps', 'ai-services');
const whatsappDir = path.join(rootDir, 'apps', 'whatsapp-gateway');
const mitraOsDir = path.join(rootDir, 'apps', 'mitra-os-web');
const dukaanInDir = path.join(rootDir, 'apps', 'dukaan-in-next');

console.log('================================================================');
console.log('       🚀 DukaanMitra-OS Unified AI Commerce System Launcher    ');
console.log('================================================================');
console.log('Starting Microservices & Web Frontends:');
console.log('  1. Core Engine (Node.js/Express)   -> http://localhost:3000');
console.log('  2. AI Services (FastAPI/Python)    -> http://localhost:8000');
console.log('  3. OpenWA WhatsApp Gateway         -> http://localhost:2785');
console.log('  4. MitraOS Web Console (Vite)      -> http://localhost:5173');
console.log('  5. DukaanMitra.in Portal (Next.js) -> http://localhost:3002');
console.log('----------------------------------------------------------------\n');

const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const pythonBin = process.env.PYTHON_BIN || 'python';

// 1. Launch Core Engine
const coreProcess = spawn(npmCmd, ['run', 'dev'], {
  cwd: coreDir,
  stdio: 'inherit',
  shell: true,
  env: {
    ...process.env,
    PORT: '3000',
    QUEUE_MODE: 'memory',
    REDIS_URL: 'memory',
    OPENWA_URL: 'http://localhost:2785',
    AI_SERVICES_URL: 'http://127.0.0.1:8000',
  },
});

// 2. Launch Python AI Services
const aiProcess = spawn(pythonBin, ['-m', 'uvicorn', 'app:app', '--port', '8000', '--reload'], {
  cwd: aiDir,
  stdio: 'inherit',
  shell: true,
});

// 3. Launch OpenWA WhatsApp Gateway
const whatsappProcess = spawn(npmCmd, ['run', 'dev'], {
  cwd: whatsappDir,
  stdio: 'inherit',
  shell: true,
  env: {
    ...process.env,
    OPENWA_PORT: '2785',
    CORE_WEBHOOK_URL: 'http://localhost:3000/whatsapp/openwa/webhook',
  },
});

// 4. Launch MitraOS Web Console
const mitraOsProcess = spawn(npmCmd, ['run', 'dev'], {
  cwd: mitraOsDir,
  stdio: 'inherit',
  shell: true,
  env: {
    ...process.env,
    PORT: '5173',
    VITE_API_URL: process.env.VITE_API_URL || 'http://localhost:8000',
  },
});

// 5. Launch Commercial DukaanMitra.in Next.js Portal
const dukaanInProcess = spawn(npmCmd, ['run', 'dev'], {
  cwd: dukaanInDir,
  stdio: 'inherit',
  shell: true,
  env: {
    ...process.env,
    PORT: '3002',
    NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000',
  },
});

const childProcesses = [
  { name: 'Core Engine', proc: coreProcess },
  { name: 'AI Services', proc: aiProcess },
  { name: 'OpenWA Gateway', proc: whatsappProcess },
  { name: 'MitraOS Web', proc: mitraOsProcess },
  { name: 'Dukaan.in Next', proc: dukaanInProcess },
];

let isCleaningUp = false;

function terminateChild(proc) {
  if (!proc || proc.exitCode !== null || proc.killed) {
    return;
  }
  try {
    if (process.platform === 'win32' && proc.pid) {
      execSync(`taskkill /PID ${proc.pid} /T /F`, { stdio: 'ignore' });
    } else {
      proc.kill('SIGTERM');
    }
  } catch (_) {}
}

function cleanup() {
  if (isCleaningUp) {
    return;
  }
  isCleaningUp = true;
  console.log('\nStopping all DukaanMitra-OS services...');
  for (const { proc } of childProcesses) {
    terminateChild(proc);
  }
  process.exit(0);
}

process.on('SIGINT', cleanup);
process.on('SIGTERM', cleanup);
