# Multi-stage production container for DukaanMitra-OS
# Stage 1: Build TypeScript Core Engine
FROM node:20-bookworm-slim AS core-builder
WORKDIR /app
COPY package.json ./
COPY packages/rbac-contract ./packages/rbac-contract
COPY apps/core-engine/package.json ./apps/core-engine/
RUN npm install --workspace=packages/rbac-contract --workspace=apps/core-engine --legacy-peer-deps --no-audit --no-fund
COPY apps/core-engine ./apps/core-engine
RUN npm --prefix apps/core-engine run prisma:generate && npm --prefix apps/core-engine run build && mkdir -p apps/core-engine/node_modules

# Stage 2: Unified Production Runner (Node.js + Python 3.11)
FROM python:3.11-slim-bookworm AS runner
WORKDIR /app

# Install Node.js, SQLite3 and required build tools
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    sqlite3 \
    && curl -fsSL https://deb.nodesource.com/setup_20.x | bash - \
    && apt-get install -y --no-install-recommends nodejs \
    && rm -rf /var/lib/apt/lists/*

# Install Python dependencies
COPY apps/ai-services/requirements.txt ./apps/ai-services/
RUN pip install --no-cache-dir -r ./apps/ai-services/requirements.txt

# Copy built artifacts and source code
COPY --from=core-builder /app/node_modules ./node_modules
COPY --from=core-builder /app/packages/rbac-contract ./packages/rbac-contract
COPY --from=core-builder /app/apps/core-engine/dist ./apps/core-engine/dist
COPY --from=core-builder /app/apps/core-engine/node_modules ./apps/core-engine/node_modules
COPY apps/core-engine/package.json ./apps/core-engine/
COPY apps/ai-services ./apps/ai-services
COPY scripts ./scripts
COPY package.json ./

RUN mkdir -p /app/data

ENV NODE_ENV=production
ENV PYTHONUNBUFFERED=1
ENV PORT=3000
ENV DUKAANMITRA_DB=/app/data/dukaanmitra.db

EXPOSE 3000 8000

CMD ["node", "scripts/start-production.js"]
