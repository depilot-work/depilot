# syntax=docker/dockerfile:1
# lp-insight — read/strategy service. Build context is the REPOSITORY ROOT, because this package
# compiles in modules from src/lib, config/ and abi/ that it shares with the app:
#
#   docker build -f insight/Dockerfile -t lp-insight .

FROM node:24.21.0-alpine AS builder
WORKDIR /repo

# Root install first: viem lives here (insight/.npmrc keeps it out of the package's own node_modules,
# so there is exactly one copy and one identity of its types).
COPY package.json package-lock.json* ./
RUN npm ci --ignore-scripts

COPY insight/package.json insight/package-lock.json* insight/.npmrc ./insight/
RUN cd insight && npm ci --ignore-scripts

COPY tsconfig.json ./
COPY src ./src
COPY config ./config
COPY abi ./abi
# The skill reader and the skill itself: the bundle imports the reader, the build refuses to ship
# without the files, and the runner stage takes them from here so both stages see the same tree.
COPY mcp/skillres.ts ./mcp/skillres.ts
COPY mcp/plugin/skills/envelop-mcp-lp ./mcp/plugin/skills/envelop-mcp-lp
# The cloud executor (task_273) runs mcp's engine inside relayer.mjs: its sources, its version (a strategy's
# `requires` is checked against it) and the bundled strategies (envelop/*). Only viem and zod are imported,
# and both resolve from the root install.
COPY mcp/*.ts mcp/package.json ./mcp/
COPY mcp/strategies ./mcp/strategies
COPY insight ./insight

RUN cd insight && node build.mjs

# ---- runner: Node, one bundle, and pg ----
FROM node:24.21.0-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8787

# `pg` is external to the bundle on purpose — it resolves its own backend by require at run time, and
# inlining that is how a bundled Postgres client fails at connect rather than at build. Its own
# `pg-connection-string` is installed alongside, pinned to the same version pg depends on, because the
# service imports it directly to read the DSN with libpq's meaning (indexDb.ts).
COPY insight/package.json ./package.json
RUN npm install --omit=dev --no-audit --no-fund pg@8.13.1 pg-connection-string@2.14.0 && npm cache clean --force

COPY --from=builder /repo/insight/dist/server.mjs ./server.mjs
# lp-monitor (task_170) runs from this same image with `command: node monitor.mjs` — see docker-compose.
COPY --from=builder /repo/insight/dist/monitor.mjs ./monitor.mjs
# lp-relayer (task_249, stage 2) runs from this image too, `command: node relayer.mjs`. The image carries
# no key: the relayer generates its own on the host, into the /keys volume, at first start.
COPY --from=builder /repo/insight/dist/relayer.mjs ./relayer.mjs
# The executor's bundled strategies, read from next to relayer.mjs (EXECUTOR_BUNDLED_STRATEGIES overrides).
COPY --from=builder /repo/mcp/strategies ./strategies
# The agent skill, served as MCP resources (insight/skill.ts looks for ./skill first). Same files the
# local server ships; not a copy in the repository, only in the image.
COPY --from=builder /repo/mcp/plugin/skills/envelop-mcp-lp ./skill

# /data is the monitor's state directory. Created here, owned by the runtime user, so a fresh named
# volume mounted over it inherits that ownership — a volume Docker creates for a path missing from the
# image comes up root-owned, and the monitor could not write its state at all.
# /keys is the relayer's key directory, 0700 for the same reason: a fresh `relayer_keys` volume takes the
# image directory's owner and mode, and nobody but the runtime user may list it.
RUN addgroup --system --gid 1001 nodejs && adduser --system --uid 1001 insight \
  && mkdir -p /data /keys && chown insight:nodejs /data /keys && chmod 0700 /keys
USER insight
EXPOSE 8787

# Liveness only, and deliberately not a database probe: this service is built to answer from the
# Envelop oracle when the index is unreachable, so "the database is down" is a degraded answer rather
# than a dead process. A probe that restarted the container for it would turn a designed fallback into
# an outage.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.mjs"]
