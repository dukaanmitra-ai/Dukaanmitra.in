# DukaanMitra-OS Monorepo Agent & Verification Guide

This repository contains six active packages verified in parallel by `.github/workflows/ci-cd.yml` on every pull request and push to `main`/`master`.

Before pushing changes, run the exact local build and test commands below for the packages you modified (or all six for cross-cutting changes).

## CI Verification Commands by Package

### 1. Core Engine (`apps/core-engine`) — `core-engine-verify`
Installs dependencies from lockfile, builds TypeScript, runs the three `tsx` tests (`apps/core-engine/test/`), both Jest suites (`apps/core-engine/tests/`), and the root Node integration/deployment/domain validation scripts:

```bash
npm --prefix apps/core-engine ci
npm --prefix apps/core-engine run build
npm test
```

To run only the Core Engine Jest tests:

```bash
npm --prefix apps/core-engine run test:jest
```

### 2. AI Services (`apps/ai-services`) — `ai-services-verify`
Installs Python dependencies plus `pytest` and `httpx`, then runs all 13 Python test files under `apps/ai-services/tests/`:

```bash
python -m pip install --upgrade pip
pip install -r apps/ai-services/requirements.txt pytest httpx
PYTHONPATH=apps/ai-services pytest apps/ai-services/tests
```

### 3. Mitra OS Web (`apps/mitra-os-web`) — `mitra-os-web-verify`
Installs dependencies from lockfile, runs the Vite + esbuild production build, and runs Vitest in single-run mode (non-watching) from the `apps/mitra-os-web` directory:

```bash
npm --prefix apps/mitra-os-web ci
npm --prefix apps/mitra-os-web run build
(cd apps/mitra-os-web && npx vitest run)
```

### 4. Dukaan.in Next.js (`apps/dukaan-in-next`) — `dukaan-in-next-verify`
Installs dependencies from lockfile and runs the Next.js production build (provide placeholder `NEXT_PUBLIC_FIREBASE_*` values when `.env.local` is not configured):

```bash
npm --prefix apps/dukaan-in-next ci
NEXT_PUBLIC_FIREBASE_API_KEY=ci-placeholder \
NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN=ci-project.firebaseapp.com \
NEXT_PUBLIC_FIREBASE_PROJECT_ID=ci-project \
NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET=ci-project.appspot.com \
NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID=000000000000 \
NEXT_PUBLIC_FIREBASE_APP_ID=1:000000000000:web:000000000000 \
npm --prefix apps/dukaan-in-next run build
```

### 5. WhatsApp Gateway (`apps/whatsapp-gateway`) — `gateway-and-sdk-verify`
Installs dependencies and compiles TypeScript (`tsc`):

```bash
npm --prefix apps/whatsapp-gateway install
npm --prefix apps/whatsapp-gateway run build
```

### 6. DukaanMitra SDK (`sdks/dukaan-mitra-sdk`) — `gateway-and-sdk-verify`
Installs dependencies and compiles TypeScript (`tsc`) with type declarations:

```bash
npm --prefix sdks/dukaan-mitra-sdk install
npm --prefix sdks/dukaan-mitra-sdk run build
```

### 7. Docker Composition Check — `docker-composition-check`
Runs after all five verification jobs succeed:

```bash
docker compose config
docker compose -f docker-compose.yml config
docker build -t dukaanmitra-os:latest .
```

## Notes
- Use `npm ci` only for packages with committed lockfiles (`apps/core-engine`, `apps/mitra-os-web`, `apps/dukaan-in-next`).
- Use `npm install` for packages without committed lockfiles (`apps/whatsapp-gateway`, `sdks/dukaan-mitra-sdk`).
- Always invoke Vitest via `(cd apps/mitra-os-web && npx vitest run)` rather than `npm --prefix apps/mitra-os-web test` so runs load `apps/mitra-os-web/vite.config.ts` and exit instead of entering watch mode.
