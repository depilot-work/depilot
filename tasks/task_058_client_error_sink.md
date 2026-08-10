# task_058 — Everything that breaks in the user's browser goes nowhere

## Why

Filed as `2026-08-10-client-errors-go-nowhere` on the quality board
(`qa-workspace/quality/findings/`), carried over from audit 2026-08 finding **3.14**, which the
remediation table left as `**not changed** — needs a reporting sink decision`.

An exception on the client lands in an error boundary and goes to `console.error` — the console of
the user's browser, which nobody reads. We learn about a broken screen when somebody writes to us.
The blind spot sits exactly on the paths where money moves: deposit, allocate, withdraw.

`src/app/global-error.tsx` does not exist either, so a crash in the root layout is currently caught
by nothing at all.

## The sink decision

Taken, with `stack-advisor` (full reasoning and sources in the agent's report; summary here because
this is where it has to survive):

**Own minimal sink, not Sentry** — for now, and with two corrections to the naive version:

* **Write NDJSON to a mounted volume, not to stdout.** `docker-compose.yaml` caps container logs at
  `max-size: 200k` × `max-file: 10` — a **2 MB ring buffer for the whole service**. Client errors in
  that ring would evict the server logs, and a noisy crawler-hit route would evict the evidence
  within minutes. Follow the `src/lib/server/rpcMetrics.ts` idiom: env-gated, `appendFile`,
  fire-and-forget, never throws into the request path.
* **Shape the payload like Sentry's `exception` interface**, so a later move to a Sentry-protocol
  receiver is a change of sink, not a re-instrumentation.

Why not Sentry today, in short: `@sentry/nextjs` costs ~57 KB gz on the client (its own size-limit
for `init()` alone) against a 635 KB gz bundle the audit already flags as unmeasured, and tree
shaking is **not supported under Turbopack** — which this project builds with. Its one decisive
advantage, symbolication, is degraded on exactly this stack: `getsentry/sentry-javascript#18248`
("function names remain mangled on Next 16 + Turbopack") has been open since 2025-11 and was still
open in 2026-07. Self-hosted Sentry needs 4 CPU / 16 GB RAM / 9+ containers — not happening on the
box that also runs Traefik and the oracle stack. And viem/wagmi errors carry **wallet addresses and
amounts inside `message`**, not just in the stack, so redaction has to be written by hand either
way; keeping it inside our perimeter is strictly less exposure.

**When to revisit** (any one is the trigger, and the target is then Bugsink on our own box, not
SaaS): more than 3–5 distinct fingerprints a week; a minified stack failing to yield a diagnosis
twice in a row; a second human who needs alerts; or Sentry closing #18248.

**Scope discipline, stated up front:** route handler + fingerprint + NDJSON + the duty agent reading
it. The known failure mode of a homegrown sink is growing into 500 lines of dedup, retention and
alerting — i.e. into a worse Sentry. **The moment a third feature is wanted, that is the signal to
migrate, not to keep writing.**

## What to build

1. `src/app/global-error.tsx` — the root-layout boundary that does not exist yet.
2. Client hook: `error` + `unhandledrejection` listeners → `POST /api/client-error`, plus the
   existing boundaries reporting through the same path.
3. `src/app/api/client-error/route.ts` → `src/lib/server/clientErrors.ts` (logic in `lib/` so the
   coverage gate sees it).
4. `instrumentation.ts` with `onRequestError`: server-component errors reach the browser as an
   opaque `digest` only, so without this half the client report cannot be tied to anything.

Rules the implementation must honour:

* **Allowlist the payload, never denylist it.** Send exactly: error class, message (redacted),
  top N stack frames, route pattern (not the resolved URL — `/manager/130/0x…` is a wallet address),
  chain id, build sha, timestamp, fingerprint. Anything not on the list does not travel.
* **Ignore-list from day one.** Wallet extensions dominate dapp error volume: `User rejected the
  request`, `window.ethereum` conflicts, injected-script frames, and cross-origin `Script error.`
  Without a filter the sink drowns on week one.
* **Throttle on `CF-Connecting-IP`**, not `X-Forwarded-For` — the latter is trivially forged from
  outside, and everything reaches us through Cloudflare.
* **Fingerprint server-side**: hash of (error class + top 3 frames). This is the one grouping feature
  worth writing, and it is the field Sentry would group on later.
* Env-gated by the log path, like `RPC_METRICS_LOG`; inert when unset. The volume and its rotation
  are a deploy-side change (`docker-compose.yaml` + the deploy job) — coordinate with
  `envelop-devops`, do not hand-edit the host.

## How to verify

```bash
npm run lint && npm run typecheck && npm run coverage && npm run build
```

Throw from a test page → one NDJSON line appears in the log file, carrying the fingerprint and no
wallet address anywhere in it. Throw the same error again → the throttle collapses the repeat. Throw
a `User rejected the request` → nothing is written. Kill the log path env var → the app behaves
identically and writes nothing.

Then: the daily duty run's UX section (`qa-workspace/quality/checklists/ux.md`) reads this file
instead of saying "источник отсутствует".

## What landed

Verified against a local production server with `CLIENT_ERROR_LOG` set — seven identical reports,
one wallet-noise report, then the same with the variable unset:

```
204 204 204 204 204 204 204     # always 204: a page that just crashed gets no second failure
noise=204                        # accepted and dropped
--- lines written: 5 ---         # throttle at 5 per (CF-Connecting-IP, fingerprint) per 10 min
{"t":…,"kind":"boundary","type":"ContractFunctionExecutionError",
 "value":"execution reverted for 0x…",                       # message redacted
 "frames":[{"fn":"allocate","at":"/_next/static/chunks/app.js:4:120"}],
 "route":"/manager/:n/:hex/allocate",                        # path pattern, not the wallet
 "chainId":130,"version":"dev","fingerprint":"aebc27e0725a"}
```

A `cookie` field sent alongside does not appear in the record — the payload is built, not filtered.
With the variable unset nothing is written and the endpoint behaves identically.

Two things worth knowing for the next change here:

* **`instrumentation.ts` is compiled for every runtime Next may start, edge included**, and the
  build fails there on `node:fs`/`node:crypto`. The `process.env.NEXT_RUNTIME !== "nodejs"` guard
  must come first *and* the import must stay dynamic — a top-level import is bundled for edge no
  matter what guards its use.
* **The container runs as uid 1001 and the bind-mounted directory belongs to the host user.** The
  deploy job creates `logs/` with mode 0777 for that reason. Since the sink is fire-and-forget, a
  permissions mistake here loses reports *silently* — if the file stays empty in production, suspect
  ownership before suspecting the code.

Rotation is a host concern and is not optional: `qa-workspace/ops/monitoring/logrotate-unisafe-client-errors`
(`copytruncate`, because the writer never reopens the file), to be installed via `envelop-devops`.
