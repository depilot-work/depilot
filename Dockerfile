# syntax=docker/dockerfile:1
# Next.js production image — multi-stage standalone build (best practice).

FROM node:24.21.0-alpine AS base
RUN apk add --no-cache libc6-compat
ENV NEXT_TELEMETRY_DISABLED=1

# ---- deps: install from lockfile only (cached unless deps change) ----
FROM base AS deps
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci

# ---- builder: compile the app ----
FROM base AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .

# NEXT_PUBLIC_* are inlined into the client bundle at build time, so they must be ARGs here.
# THEGRAPH_API_KEY is deliberately NOT among them: it is read server-side at request time
# (config/subgraphs.ts) and arrives through the runtime env_file, so it never enters an image layer.
ARG NEXT_PUBLIC_DEFAULT_CHAIN_ID=130
ARG NEXT_PUBLIC_GTM_ID
ENV NEXT_PUBLIC_DEFAULT_CHAIN_ID=$NEXT_PUBLIC_DEFAULT_CHAIN_ID
ENV NEXT_PUBLIC_GTM_ID=$NEXT_PUBLIC_GTM_ID

# Emit the standalone server bundle (.next/standalone) the runner stage copies below. Gated by this
# flag so local/CI builds stay non-standalone and `next start` (the visual harness) serves correctly.
ENV NEXT_STANDALONE=1

RUN npm run build

# ---- runner: minimal runtime (standalone server) ----
FROM base AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
ENV HOSTNAME=0.0.0.0

RUN addgroup --system --gid 1001 nodejs \
  && adduser --system --uid 1001 nextjs

# Standalone output bundles a trimmed node_modules + server.js; static assets are copied alongside.
COPY --from=builder /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

USER nextjs
EXPOSE 3000

# Liveness for the host's docker-monitor and autoheal, which until task_060 saw only "the container is
# running" — the 2 h 25 min degraded episode of 2026-08-11 was invisible to both.
#
# What this catches is deliberately narrower than what /api/health knows: the endpoint answers 503
# only on `fail` (nothing critical responds), while `degraded` is a 200. So an unhealthy container
# here means the app itself is unusable, NOT that one upstream is flaky — restarting a container
# does not fix The Graph, it only hides that it broke. The degraded signal stays with the external
# synthetic checker (qa-workspace/ops/monitoring/), which is off-box and can tell the difference.
#
# 5 min, not the Docker default 30 s: each check that misses the endpoint's 30 s cache costs a real
# round of upstream RPC calls against paid providers. This cadence matches the external checker's,
# so the probe traffic stays the same order of magnitude it already is.
#
# busybox wget (in the alpine base) exits non-zero on 5xx, which is the whole condition.
# 20 s, not 10: since task_061 the endpoint also asks its own /api/pools per chain, and the first
# call after a start misses that route's hourly cache and runs real discovery upstream.
HEALTHCHECK --interval=5m --timeout=20s --start-period=30s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:3000/api/health || exit 1

CMD ["node", "server.js"]
