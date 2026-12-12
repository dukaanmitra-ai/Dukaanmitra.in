FROM node:20-alpine@sha256:fb4cd12c85ee03686f6af5362a0b0d56d50c58a04632e6c0fb8363f609372293
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/workflow-guard ./packages/workflow-guard
COPY apps/dukaan-in-next/package.json ./apps/dukaan-in-next/
RUN npm ci --workspace=apps/dukaan-in-next
COPY apps/dukaan-in-next ./apps/dukaan-in-next
WORKDIR /app/apps/dukaan-in-next
ARG NEXT_PUBLIC_API_URL
ENV NEXT_PUBLIC_API_URL=${NEXT_PUBLIC_API_URL}
RUN npm run build && chown -R node:node /app
ENV NODE_ENV=production
ENV PORT=3002
USER node
EXPOSE 3002
CMD ["npm", "start"]
