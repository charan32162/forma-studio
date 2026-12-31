FROM node:24-bookworm-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build && rm -rf .next/cache

FROM node:24-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 FORMA_DATA_DIR=/data
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY --from=build --chown=node:node /app/.next ./.next
COPY public ./public
COPY next.config.mjs ./
COPY lib ./lib
COPY scripts/check-fal.mts scripts/start-hosted.mts ./scripts/
# The launcher drops root after preparing the volume, before opening SQLite or HTTP.
CMD ["node", "--experimental-strip-types", "scripts/start-hosted.mts"]
