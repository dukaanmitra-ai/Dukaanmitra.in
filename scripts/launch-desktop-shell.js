/**
 * DukaanMitra End-User Desktop Shell Launcher
 * Opens the authenticated web workspace (https://dukaanmitra.in) without
 * spawning local developer microservices on end-user machines.
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const rootDir = path.resolve(__dirname, '..');
const configPath = path.join(rootDir, 'desktop', 'desktop-shell.config.json');
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));

function resolveWorkspaceUrl(rawUrl) {
  const candidate = (rawUrl || config.workspaceUrl || 'https://dukaanmitra.in').trim();
  const parsed = new URL(candidate);
  const origin = `${parsed.protocol}//${parsed.host}`;
  if (!config.allowedOrigins.includes(origin)) {
    throw new Error(
      `Untrusted workspace origin '${origin}'. Allowed origins: ${config.allowedOrigins.join(', ')}`
    );
  }
  return parsed.toString();
}

function main() {
  const args = new Set(process.argv.slice(2));
  const workspaceUrl = resolveWorkspaceUrl(process.env.DUKAANMITRA_WORKSPACE_URL);

  if (args.has('--dry-run')) {
    console.log(
      JSON.stringify(
        {
          mode: config.mode,
          workspaceUrl,
          spawnLocalMicroservices: false,
        },
        null,
        2
      )
    );
    return;
  }

  console.log(`Opening DukaanMitra authenticated workspace: ${workspaceUrl}`);
  const platform = process.platform;
  if (platform === 'win32') {
    spawn('cmd', ['/c', 'start', '', workspaceUrl], { detached: true, stdio: 'ignore' }).unref();
  } else if (platform === 'darwin') {
    spawn('open', [workspaceUrl], { detached: true, stdio: 'ignore' }).unref();
  } else {
    spawn('xdg-open', [workspaceUrl], { detached: true, stdio: 'ignore' }).unref();
  }
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error(`[desktop-shell] ${err.message}`);
    process.exit(1);
  }
}

module.exports = { resolveWorkspaceUrl };
