FROM node:20-bookworm-slim@sha256:2cf067cfed83d5ea958367df9f966191a942351a2df77d6f0193e162b5febfc0 AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
COPY packages/workflow-guard ./packages/workflow-guard
COPY apps/core-engine/package.json ./apps/core-engine/
RUN npm ci --workspace=apps/core-engine --include=dev
COPY apps/core-engine/prisma ./apps/core-engine/prisma
RUN npm --prefix apps/core-engine run prisma:generate
COPY apps/core-engine/tsconfig.json ./apps/core-engine/
COPY apps/core-engine/src ./apps/core-engine/src
RUN npm --prefix apps/core-engine run build

FROM node:20-bookworm-slim@sha256:2cf067cfed83d5ea958367df9f966191a942351a2df77d6f0193e162b5febfc0
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
COPY package.json package-lock.json ./
COPY --from=build /app/packages/workflow-guard ./packages/workflow-guard
COPY apps/core-engine/package.json ./apps/core-engine/
RUN npm ci --workspace=apps/core-engine --omit=dev && npm cache clean --force
COPY apps/core-engine/prisma ./apps/core-engine/prisma
# The generated Prisma engine/client is produced in the build image. Keeping it
# avoids downloading a CLI at runtime and makes the image reproducible.
COPY --from=build /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=build /app/node_modules/@prisma/client ./node_modules/@prisma/client
COPY --from=build /app/apps/core-engine/dist ./apps/core-engine/dist
RUN chown -R node:node /app
USER node
EXPOSE 8080
CMD ["node", "apps/core-engine/dist/index.js"]
