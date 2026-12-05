FROM node:26.14-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM node:26.14-alpine AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM node:26.14-alpine AS run
WORKDIR /app
ENV NODE_ENV=production \
    PORT=41100 \
    HOSTNAME=0.0.0.0 \
    DATA_DIR=/data \
    CONFIG_DIR=/config \
    NEXT_TELEMETRY_DISABLED=1
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
COPY scripts/no-timeout.cjs ./no-timeout.cjs
COPY scripts/set-password.mjs ./set-password.mjs
COPY --from=deps /app/node_modules/bcryptjs ./node_modules/bcryptjs
COPY --from=deps /app/node_modules/yaml ./node_modules/yaml
RUN mkdir -p /data /config && chown node:node /data /config
USER node
VOLUME ["/data", "/config"]
EXPOSE 41100
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:41100/ || exit 1
CMD ["node", "-r", "./no-timeout.cjs", "server.js"]
