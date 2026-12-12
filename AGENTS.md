# DukaanMitra-OS Monorepo Contributor & Agent Guide

This repository enforces unified polyglot linting, formatting, and static audit guardrails across TypeScript, JavaScript, and Python workspaces. Every command below matches the exact steps executed in `.github/workflows/ci-cd.yml`.

## 1. Pre-Commit Hooks Setup

Install `pre-commit` once per clone so local commits automatically run Ruff, ESLint, Prettier, whitespace, and YAML/JSON syntax checks defined in `.pre-commit-config.yaml`:

```bash
pip install pre-commit
pre-commit install
```

Run all pre-commit hooks manually across the entire repository:

```bash
pre-commit run --all-files
```

## 2. Installing Dependencies

Install Node.js and Python dependencies before running lint, format, build, or test commands:

```bash
# Monorepo root and workspaces (apps/mitra-os-web, apps/core-engine, packages/*, sdks/*)
npm ci --legacy-peer-deps

# Standalone Next.js app and Firebase Functions
npm --prefix apps/dukaan-in-next ci
npm --prefix apps/dukaan-in-next/functions ci

# Core Engine standalone lockfile and Prisma client (used by test-and-verify)
npm --prefix apps/core-engine ci
npm --prefix apps/core-engine run prisma:generate

# Python AI service dependencies and Ruff linter/formatter
python -m pip install --upgrade pip
pip install -r apps/ai-services/requirements.txt
pip install ruff
```

## 3. Linting, Formatting, and Static Audits (CI Parity)

All checks are strict and must exit with code `0`. Do not disable lint rules, add blanket ignore directives, or mask non-zero exit codes.

### Root Convenience Scripts

```bash
# Run all JS/TS and Python linters
npm run lint

# Run all JS/TS linters across backend, packages, SDKs, and frontends
npm run lint:js

# Run Ruff lint checks across Python services, packages, SDKs, and scripts
npm run lint:py

# Run Prettier and Ruff format checks
npm run format:check
```

### Individual CI Steps (`lint-and-static-checks` job)

Each command below maps 1-to-1 to a step in `.github/workflows/ci-cd.yml`:

```bash
# 1. Lint Backend, Packages & SDKs (shared root eslint.config.mjs)
npx eslint apps/core-engine apps/whatsapp-gateway packages/enterprise-agents sdks/dukaan-mitra-sdk

# 2. Lint Mitra OS Web (apps/mitra-os-web/eslint.config.js)
npm --prefix apps/mitra-os-web run lint

# 3. Lint Dukaan Next.js App (apps/dukaan-in-next/.eslintrc.json)
npm --prefix apps/dukaan-in-next run lint

# 4. Lint Firebase Functions (apps/dukaan-in-next/functions/.eslintrc.js)
npm --prefix apps/dukaan-in-next/functions run lint

# 5. Check Formatting (Prettier via .prettierrc.json & .prettierignore)
npx prettier --check .

# 6. Lint Python Services, Packages & SDKs (Ruff via pyproject.toml)
ruff check apps/ai-services packages/agent-mesh sdks/agent-development-kit apps/mitra-os-web/scripts/i18n-checker.py

# 7. Check Python Formatting (Ruff via pyproject.toml)
ruff format --check apps/ai-services packages/agent-mesh sdks/agent-development-kit apps/mitra-os-web/scripts/i18n-checker.py

# 8. Run i18n Audit
npm --prefix apps/mitra-os-web run i18n-audit

# 9. Run WCAG Heading Audit
npm --prefix apps/mitra-os-web run heading-audit
```

## 4. Build, Test, and Deployment Verification (`test-and-verify`, `ai-n8n-contracts`, & `docker-composition-check` jobs)

```bash
# Build TypeScript Core Engine
npm --prefix apps/core-engine run build

# Build all primary apps (Core Engine + Mitra OS Web)
npm run build:all

# Build Next.js App
npm run build:dukaanin

# Build WhatsApp Gateway
npm run build:whatsapp

# Run Unified Test Matrix (Core Engine tests, OpenWA integration, deployment, domain, n8n, & font validation)
npm test

# Validate Deployment Configurations
node scripts/validate-deployments.js

# Validate Domain Routing
node scripts/validate-domain-routing.js

# Validate Versioned n8n Workflows & Groq/HMAC Contract Tests
node scripts/validate-n8n-contracts.js
pytest apps/ai-services/tests/test_groq_and_n8n_contracts.py apps/ai-services/tests/test_sandbox_api.py apps/ai-services/tests/test_sandbox_policy.py

# Validate Stitch Material Symbols Font Subsetting
npm run validate:stitch-fonts
npm run test:stitch-fonts

# Run Mitra OS Web unit tests
npm run test:mitraos

# Validate Docker Compose Configuration & Build Production Container
docker compose config
docker compose -f docker-compose.yml config
docker build -t dukaanmitra-os:latest .
```

## 5. CI Guardrails & Configuration Reference

- `.github/workflows/ci-cd.yml` is checked by `scripts/validate-deployments.js`, which requires `actions/checkout@v4` and `npm test` to remain present.
- Pull request runs use workflow concurrency with `cancel-in-progress: ${{ github.event_name == 'pull_request' }}` so superseded PR runs cancel while pushes to `main`/`master` run to completion.
- `.pre-commit-config.yaml`: Local Git pre-commit hooks (Ruff, ESLint, Prettier, whitespace, YAML/JSON).
- `pyproject.toml`: Ruff lint and format rules for Python workspaces.
- `.prettierrc.json` & `.prettierignore`: Repository-wide Prettier formatting configuration.
- `eslint.config.mjs`: Shared ESLint v9 flat config for `apps/core-engine`, `apps/whatsapp-gateway`, `packages/enterprise-agents`, and `sdks/dukaan-mitra-sdk`.
- `apps/mitra-os-web/eslint.config.js`: Strict ESLint v9 flat config for Mitra OS Web (including `server/**`, React, React Hooks, and TypeScript rules).
- `apps/dukaan-in-next/.eslintrc.json`: Next.js Core Web Vitals ESLint configuration.
- `apps/dukaan-in-next/functions/.eslintrc.js`: Firebase Cloud Functions ESLint configuration.
