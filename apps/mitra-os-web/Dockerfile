FROM node:20-alpine@sha256:fb4cd12c85ee03686f6af5362a0b0d56d50c58a04632e6c0fb8363f609372293
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/mitra-os-web/package.json ./apps/mitra-os-web/
RUN npm ci --workspace=apps/mitra-os-web
COPY apps/mitra-os-web ./apps/mitra-os-web
WORKDIR /app/apps/mitra-os-web
ARG VITE_API_URL
ENV VITE_API_URL=${VITE_API_URL}
RUN npm run build && chown -R node:node /app
ENV NODE_ENV=production
USER node
EXPOSE 3000
CMD ["npm", "start"]
