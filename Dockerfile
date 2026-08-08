# syntax=docker/dockerfile:1
# Next.js production image — multi-stage standalone build (best practice).

FROM node:20-alpine AS base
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
CMD ["node", "server.js"]
