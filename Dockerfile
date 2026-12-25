# syntax=docker/dockerfile:1

# The VPS deployment: Next.js standalone server, Node 22, pnpm.
#
# Build-time public values are the only build-arg inputs:
#   docker compose build --build-arg NEXT_PUBLIC_SITE_URL=https://bikry.store \
#     --build-arg NEXT_PUBLIC_MEDIA_BASE_URL=https://media.bikry.store
#
# Runtime secrets come from the environment (docker-compose `env_file`), never
# from this file or the repository.

FROM node:22-bookworm-slim AS base

ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    NEXT_TELEMETRY_DISABLED=1

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && corepack enable \
    && corepack prepare pnpm@10.20.0 --activate

WORKDIR /app

# ---------------------------------------------------------------------------
# Dependencies
# ---------------------------------------------------------------------------
FROM base AS deps

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

# ---------------------------------------------------------------------------
# Build (Next.js standalone output)
# ---------------------------------------------------------------------------
FROM base AS builder

ARG NEXT_PUBLIC_SITE_URL=https://bikry.store
ARG NEXT_PUBLIC_MEDIA_BASE_URL=https://media.bikry.store
ENV NEXT_PUBLIC_SITE_URL=$NEXT_PUBLIC_SITE_URL \
    NEXT_PUBLIC_MEDIA_BASE_URL=$NEXT_PUBLIC_MEDIA_BASE_URL

COPY --from=deps /app/node_modules ./node_modules
COPY . .

RUN pnpm build

# ---------------------------------------------------------------------------
# Runtime
# ---------------------------------------------------------------------------
FROM node:22-bookworm-slim AS runner

ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000

WORKDIR /app

RUN groupadd --system --gid 1001 nextjs \
    && useradd --system --uid 1001 --gid nextjs --home-dir /app nextjs

COPY --from=builder --chown=nextjs:nextjs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nextjs /app/.next/static ./.next/static
COPY --from=builder --chown=nextjs:nextjs /app/public ./public

# Health probe and maintenance loop are plain Node scripts: the probe sends the
# maintenance secret from the runtime environment; the loop calls the internal
# sweep over the compose network.
COPY --chown=nextjs:nextjs scripts/healthcheck.mjs ./scripts/healthcheck.mjs
COPY --chown=nextjs:nextjs scripts/maintenance-cron.mjs ./scripts/maintenance-cron.mjs

USER nextjs

EXPOSE 3000
STOPSIGNAL SIGTERM

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "scripts/healthcheck.mjs"]

CMD ["node", "server.js"]
