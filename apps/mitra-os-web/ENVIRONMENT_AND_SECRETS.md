# Environment & Secrets Management Guide

This document outlines the environment configuration strategy, secrets management, and Docker orchestration for the application.

## 1. Environment Files Structure

We use a hierarchical environment configuration approach:

- **`.env.example`**: The template file committed to version control. Contains all required variables with dummy values or empty strings.
- **`.env`**: Local development environment variables. **NEVER committed to version control.**
- **`.env.production`**: Production environment variables (used by Docker Compose for local production simulation). **NEVER committed to version control.**

### Naming Conventions

- Variables exposed to the Vite client bundle MUST be prefixed with `VITE_` (e.g., `VITE_API_URL`, `VITE_GA_MEASUREMENT_ID`).
- Variables exposed to the Next.js (`apps/dukaan-in-next`) client bundle MUST be prefixed with `NEXT_PUBLIC_` (e.g., `NEXT_PUBLIC_GA_MEASUREMENT_ID`).
- Server-side only variables or build-time variables do not need a prefix (e.g., `GEMINI_API_KEY`).

### Analytics & LinkedIn Attribution Variables

Both `apps/mitra-os-web` (Vite) and `apps/dukaan-in-next` (Next.js) load GA4 and the LinkedIn Insight Tag asynchronously using typed environment variables:

| Purpose                                          | Vite (`apps/mitra-os-web`)           | Next.js (`apps/dukaan-in-next`)             | Format                          |
| :----------------------------------------------- | :----------------------------------- | :------------------------------------------ | :------------------------------ |
| GA4 Measurement ID                               | `VITE_GA_MEASUREMENT_ID`             | `NEXT_PUBLIC_GA_MEASUREMENT_ID`             | `G-XXXXXXXXXX`                  |
| LinkedIn Insight Partner ID                      | `VITE_LINKEDIN_PARTNER_ID`           | `NEXT_PUBLIC_LINKEDIN_PARTNER_ID`           | Numeric string (e.g. `1234567`) |
| LinkedIn Lead Conversion ID (Contact & WhatsApp) | `VITE_LINKEDIN_CONVERSION_ID_LEAD`   | `NEXT_PUBLIC_LINKEDIN_CONVERSION_ID_LEAD`   | Numeric string                  |
| LinkedIn Signup Conversion ID (Account Creation) | `VITE_LINKEDIN_CONVERSION_ID_SIGNUP` | `NEXT_PUBLIC_LINKEDIN_CONVERSION_ID_SIGNUP` | Numeric string                  |

- **Development behavior**: If analytics variables are omitted locally, `vite.config.ts` logs a warning and client analytics calls operate as safe no-ops without throwing errors.
- **Production CI behavior**: Format mismatches fail the build immediately. Missing analytics IDs emit a GitHub Actions `::warning::` annotation (or fail the build when `REQUIRE_ANALYTICS_ENV=true`).

## 2. Configuration Validation

We use `zod` to validate environment variables at build and development startup.

- The schema is defined in `lib/env.ts` (`analyticsEnvSchema` and `envSchema`).
- `vite.config.ts` imports and runs `validateAnalyticsEnv` and `validateEnv`.
- The application will fail fast on invalid analytics ID formats or log warnings if optional variables are missing.

## 3. Secrets Management & CI/CD

**Rule #1: Never commit secrets (API keys, database passwords, certificates) to version control.**

### Local Development

1. Copy `.env.example` to `.env`.
2. Populate the `.env` file with your local development secrets.
3. The `.gitignore` file is configured to ignore all `.env*` files (except `.env.example`).

### CI/CD Pipeline Injection

When deploying via CI/CD (e.g., GitHub Actions, Vercel, Google Cloud Build):

1. **Store Secrets Securely**: Store secrets in your CI/CD provider's secret manager (e.g., GitHub Secrets, Vercel Project Environment Variables, Google Secret Manager).
2. **Inject at Build Time**: For Vite SPAs, environment variables prefixed with `VITE_` must be available during the build step (`npm run build`).
   ```yaml
   # Example GitHub Actions snippet
   steps:
     - name: Build Application
       run: npm run build
       env:
         VITE_API_URL: ${{ secrets.VITE_API_URL }}
         VITE_GA_MEASUREMENT_ID: ${{ secrets.VITE_GA_MEASUREMENT_ID }}
         VITE_LINKEDIN_PARTNER_ID: ${{ secrets.VITE_LINKEDIN_PARTNER_ID }}
         VITE_LINKEDIN_CONVERSION_ID_LEAD: ${{ secrets.VITE_LINKEDIN_CONVERSION_ID_LEAD }}
         VITE_LINKEDIN_CONVERSION_ID_SIGNUP: ${{ secrets.VITE_LINKEDIN_CONVERSION_ID_SIGNUP }}
         GEMINI_API_KEY: ${{ secrets.GEMINI_API_KEY }}
   ```
3. **Inject at Runtime (Server/Docker)**: For server-side variables, inject them when running the Docker container.
   ```bash
   docker run -d -p 3000:3000 -e GEMINI_API_KEY=$GEMINI_API_KEY my-app:latest
   ```

## 4. Docker Orchestration

We provide optimized Docker configurations for different environments:

- **`Dockerfile.dev`**: Optimized for local development with hot-reloading. Uses volume mounts to sync local code changes.
- **`Dockerfile`**: Multi-stage build optimized for production. Compiles the app and serves it using a lightweight static file server (`serve`).
- **`docker-compose.yml`**: Orchestrates the containers.
  - Run development: `docker-compose up app-dev`
  - Run production simulation: `docker-compose up app-prod`
