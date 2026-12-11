# DukaanMitra WhatsApp Gateway - Production Dockerfile
# Multi-stage build matching apps/whatsapp-gateway/package.json (builds and runs dist/gateway.js)

# ===== Stage 1: Builder =====
FROM node:20-slim AS builder

WORKDIR /app

COPY package.json tsconfig.json ./
RUN npm install

COPY src ./src
RUN npm run build

# ===== Stage 2: Production =====
FROM node:20-slim AS production

ENV NODE_ENV=production \
    OPENWA_PORT=2785 \
    SESSION_DATA_PATH=/app/data/sessions

WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev && npm cache clean --force

COPY --from=builder /app/dist ./dist

RUN mkdir -p /app/data/sessions && chown -R node:node /app

USER node

EXPOSE 2785

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.OPENWA_PORT || 2785) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/gateway.js"]
