FROM node:20-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm install
COPY . .
ARG NEXT_PUBLIC_API_URL
ENV NEXT_PUBLIC_API_URL=${NEXT_PUBLIC_API_URL}
RUN npm run build && chown -R node:node /app
ENV NODE_ENV=production
ENV PORT=3002
EXPOSE 3002
USER node
CMD ["npm", "start"]
