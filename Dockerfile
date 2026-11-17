FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM node:22-alpine AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM node:22-alpine AS run
WORKDIR /app
ENV NODE_ENV=production \
    PORT=41100 \
    HOSTNAME=0.0.0.0 \
    DATA_DIR=/data \
    LOG_DIR=/logs \
    NEXT_TELEMETRY_DISABLED=1
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
COPY scripts/no-timeout.cjs ./no-timeout.cjs
RUN mkdir -p /data /logs && chown node:node /data /logs
USER node
VOLUME ["/data", "/logs"]
EXPOSE 41100
CMD ["node", "-r", "./no-timeout.cjs", "server.js"]
