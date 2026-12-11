/**
 * DukaanMitra AI Technologies Private Limited
 * Foreground Production Process Supervisor & Launcher (PID 1)
 */
const { spawn, spawnSync, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const rootDir = path.resolve(__dirname, '..');
const coreDist = path.join(rootDir, 'apps', 'core-engine', 'dist', 'index.js');
const coreDir = path.join(rootDir, 'apps', 'core-engine');
const aiDir = path.join(rootDir, 'apps', 'ai-services');

const corePort = String(process.env.PORT || '3000');
const aiPort = String(process.env.AI_BRAIN_PORT || '8000');
const dbPath = process.env.DUKAANMITRA_DB
  ? path.resolve(aiDir, process.env.DUKAANMITRA_DB)
  : path.join(aiDir, 'dukaanmitra.db');
const pythonBin = process.env.PYTHON_BIN || 'python';

console.log('================================================================');
console.log('  🚀  DukaanMitra AI Technologies Private Limited               ');
console.log('       Enterprise Production Process Supervisor (v1.0.0)       ');
console.log('================================================================');

// 0. Clean old processes on configured ports if running on Windows
console.log(`[LAUNCHER] Step 0: Freeing production ports (${aiPort}, ${corePort})...`);
try {
  if (process.platform === 'win32') {
    const findPorts = (port) => {
      try {
        const out = execSync(`netstat -ano | findstr :${port}`, { encoding: 'utf-8' });
        const lines = out.split('\n').filter(l => l.includes('LISTENING'));
        return lines.map(l => l.trim().split(/\s+/).pop()).filter(Boolean);
      } catch (_) { return []; }
    };
    [aiPort, corePort].forEach(port => {
      const pids = [...new Set(findPorts(port))];
      pids.forEach(pid => {
        try {
          console.log(`[LAUNCHER] Terminating previous process PID ${pid} on port ${port}...`);
          execSync(`taskkill /F /PID ${pid}`, { stdio: 'ignore' });
        } catch (_) {}
      });
    });
  }
} catch (e) {
  console.log('[LAUNCHER] Port cleanup notice:', e.message);
}

// 1. Verify build
console.log('[LAUNCHER] Step 1: Checking Core Engine build artifacts...');
try {
  if (!fs.existsSync(coreDist)) {
    console.log('[LAUNCHER] Building TypeScript core-engine...');
    execSync('npm --prefix apps/core-engine run build', { cwd: rootDir, stdio: 'inherit' });
  } else {
    console.log('[LAUNCHER] Core engine build verified at:', coreDist);
  }
} catch (err) {
  console.error('[LAUNCHER] Build verification error:', err.message);
}

// 2. Initialize Database and WAL Mode
console.log(`[LAUNCHER] Step 2: Initializing SQLite schemas at ${dbPath}...`);
try {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const initScript = [
    'import os, app, superintelligence, company_entity, dukaanmitra_platform',
    'db_path = os.environ["DUKAANMITRA_DB"]',
    'app.init_db()',
    'superintelligence.init_superintelligence_db(db_path)',
    'company_entity.init_company_db(db_path)',
    'dukaanmitra_platform.init_platform_db(db_path)',
    'print(f"Database ready in WAL mode at {db_path} with all platform tables.")'
  ].join('; ');
  const initRes = spawnSync(pythonBin, ['-c', initScript], {
    cwd: aiDir,
    stdio: 'inherit',
    env: { ...process.env, PYTHONUNBUFFERED: '1', DUKAANMITRA_DB: dbPath }
  });
  if (initRes.error) {
    console.warn('[LAUNCHER] Database initialization warning:', initRes.error.message);
  } else if (initRes.status !== 0) {
    console.warn(`[LAUNCHER] Database initialization exited with status ${initRes.status}`);
  }
} catch (err) {
  console.warn('[LAUNCHER] Database initialization warning:', err.message);
}

// 3. Launch AI Brain & Micro-Modules Service (FastAPI) in the foreground
console.log(`[LAUNCHER] Step 3: Launching AI Superintelligence Brain on :${aiPort}...`);
const aiProcess = spawn(pythonBin, ['-m', 'uvicorn', 'app:app', '--port', aiPort, '--host', '0.0.0.0'], {
  cwd: aiDir,
  stdio: 'inherit',
  env: {
    ...process.env,
    PYTHONUNBUFFERED: '1',
    AI_BRAIN_PORT: aiPort,
    DUKAANMITRA_DB: dbPath
  }
});

// 4. Launch Core Engine Service (Node.js) in the foreground
console.log(`[LAUNCHER] Step 4: Launching Core Engine & WhatsApp Router on :${corePort}...`);
const coreProcess = spawn(process.execPath, [coreDist], {
  cwd: coreDir,
  stdio: 'inherit',
  env: {
    ...process.env,
    NODE_ENV: process.env.NODE_ENV || 'production',
    PORT: corePort,
    AI_BRAIN_PORT: aiPort,
    DUKAANMITRA_DB: dbPath,
    QUEUE_MODE: process.env.QUEUE_MODE || 'memory'
  }
});

const children = [
  { name: 'ai-services', proc: aiProcess },
  { name: 'core-engine', proc: coreProcess }
];

let shuttingDown = false;
let forceExitTimer = null;

function isRunning(proc) {
  return Boolean(proc && proc.exitCode === null && proc.signalCode === null);
}

function shutdown(exitCode, reason) {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  console.log(`[LAUNCHER] Shutting down services (${reason}) with exit code ${exitCode}...`);

  const finalize = () => {
    if (forceExitTimer) {
      clearTimeout(forceExitTimer);
      forceExitTimer = null;
    }
    process.exit(exitCode);
  };

  const remaining = children.filter(({ proc }) => isRunning(proc));
  if (remaining.length === 0) {
    finalize();
    return;
  }

  let pending = remaining.length;
  remaining.forEach(({ name, proc }) => {
    proc.once('exit', () => {
      pending -= 1;
      if (pending <= 0) {
        finalize();
      }
    });
    try {
      proc.kill('SIGTERM');
    } catch (err) {
      console.warn(`[LAUNCHER] Failed to send SIGTERM to ${name}:`, err.message);
      pending -= 1;
      if (pending <= 0) {
        finalize();
      }
    }
  });

  forceExitTimer = setTimeout(() => {
    children.forEach(({ name, proc }) => {
      if (isRunning(proc)) {
        console.warn(`[LAUNCHER] Force-killing ${name} after shutdown timeout.`);
        try {
          proc.kill('SIGKILL');
        } catch (_) {}
      }
    });
    finalize();
  }, 5000);
}

children.forEach(({ name, proc }) => {
  proc.on('error', (err) => {
    console.error(`[LAUNCHER] Failed to start ${name}:`, err.message);
    shutdown(1, `${name} spawn error`);
  });

  proc.on('exit', (code, signal) => {
    if (shuttingDown) {
      return;
    }
    console.error(`[LAUNCHER] ${name} exited unexpectedly (code=${code}, signal=${signal}).`);
    const exitCode = typeof code === 'number' && code !== 0 ? code : 1;
    shutdown(exitCode, `${name} exited unexpectedly`);
  });
});

process.on('SIGTERM', () => shutdown(0, 'received SIGTERM'));
process.on('SIGINT', () => shutdown(0, 'received SIGINT'));

console.log('\n[LAUNCHER] Supervising both services in foreground mode:');
console.log(`  -> Enterprise Web Portal & App:      http://localhost:${aiPort}`);
console.log(`  -> Public Verification Portal:       http://localhost:${aiPort}/verify`);
console.log(`  -> AI Health Check:                  http://localhost:${aiPort}/api/v1/health`);
console.log(`  -> Core Engine Health Check:         http://localhost:${corePort}/api/v1/health`);
console.log(`  -> Core POS Engine & Templates:      http://localhost:${corePort}/api/templates\n`);
