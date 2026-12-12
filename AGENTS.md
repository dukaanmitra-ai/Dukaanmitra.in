# AGENTS.md

Instructions and local CI verification commands for working in `Dukaanmitra.in`.

## Repository Layout Notes

- Root `package.json` defines npm workspaces (`apps/mitra-os-web`, `apps/core-engine`, `apps/dukaan-in-next`, `apps/whatsapp-gateway`, `packages/*`, `sdks/*`) and scripts, governed by a single authoritative root `package-lock.json`.
- Python AI service dependencies live in `apps/ai-services/requirements.txt`.

## Local CI Verification Commands

Run the following commands from the repository root to match `.github/workflows/ci-cd.yml`:

### 1. Install dependencies

```bash
npm ci
npm --prefix apps/core-engine run prisma:generate
pip install -r apps/ai-services/requirements.txt
```

### 2. Build, test, and validate

```bash
npm --prefix apps/core-engine run build
npm test
node scripts/validate-deployments.js
```

### 3. Validate Docker Compose configuration

```bash
docker compose -f docker-compose.yml config
```

## CI Guardrails

- `.github/workflows/ci-cd.yml` is checked by `scripts/validate-deployments.js`, which requires a 40-character SHA-pinned `actions/checkout@<sha>` and `npm test` to remain present.
- Pull request runs use workflow concurrency with `cancel-in-progress: ${{ github.event_name == 'pull_request' }}` so superseded PR runs cancel while pushes to `main`/`master` run to completion.
