# task_056 — APR is a dash on every position card, for two unrelated reasons

## Why

Reported against `https://unisafe.envelop.is/manager/42161/0x60723973abf3bbc2ce7eb4400b728390d55e264b`:
the APR field on every position card shows `—`. It turned out to be two independent faults that
happened to produce the same symptom, and fixing either alone would have left the report half-true.

### A. The Graph key never reaches production

`config/subgraphs.ts:33` reads `process.env.THEGRAPH_API_KEY`. The deploy job wrote
`NEXT_PUBLIC_THEGRAPH_API_KEY` into `.env` (`.gitlab-ci.yml:140`), and a repo-wide grep found **zero
readers** of that name in `src/`, `config/`, `scripts/` or `mcp/`.

It is worse than a misnamed reference. Checking the project's CI/CD variables shows
`NEXT_PUBLIC_THEGRAPH_API_KEY` **has never existed** — while a correctly-named, working
`THEGRAPH_API_KEY` has been sitting there unused the whole time. So the deploy job expanded an
undefined variable to an empty string, wrote `NEXT_PUBLIC_THEGRAPH_API_KEY=` into `.env`, and never
wrote the name the code reads at all. Nothing needs to be created; the reference was simply pointed
at a name nobody ever set.

Probed against the live site:

```
GET /api/pools/8453  → {"source":"empty","pools":[],"tried":["explore","topV4"]}
```

`"subgraph"` is absent from `tried` even though Base has a subgraph id configured
(`config/subgraphs.ts:17`), which can only happen when `v4SubgraphUrl` returns null — i.e. no key.
And:

```
GET /api/pool/130/0x77ea9d2be…59c9  → {"pool":null}
```

for a pool that exists. So this was never only an Arbitrum problem: it also blanked the 14-day fee
bars on Unichain and Base, made `/pool/…` answer "Pool not found", and left Base's create flow with
**no pools at all**.

The name is a defect in itself. `NEXT_PUBLIC_*` is inlined into the client bundle at build time; a
paid Graph key must never be spelled that way.

### B. APR was gated on a subgraph that two chains deliberately do not have

`usePool.ts:13` and `useAvgApr.ts:27` gated APR on `V4_SUBGRAPH_IDS`. Ethereum and Arbitrum are
absent from that map on purpose — their V4 *analytics* subgraphs had no healthy indexer when probed
(`config/subgraphs.ts:18-22`). Meanwhile the explore gateway has been publishing a fee APR for all
four chains since task_031, and the create wizard has been showing it the whole time. The data was
there; the position card was simply not allowed to ask for it.

Confirmed by matching this manager's four poolIds against the live gateway response — all four
present, with real numbers.

## What changed

**Part A — the key.** `.gitlab-ci.yml` now writes `THEGRAPH_API_KEY`, and the `NEXT_PUBLIC_` variable
is gone from the CI file, `Dockerfile` and `docker-compose.yaml`. It is a **server-side runtime**
value: the subgraph is only ever queried from route handlers, so it arrives through the compose
`env_file` and never enters an image layer.

> **No CI/CD variable needs creating.** `THEGRAPH_API_KEY` already exists on the project with a
> working value — verified by pointing the local server at the same key, which returns 13 Base pools
> through `/api/pools/8453` with `tried: ["subgraph"]`. Merging this branch is the whole fix.
>
> Marking that variable masked and protected is worthwhile but is hygiene, not a dependency; it is
> queued in `docs/devops-queue.md` §1.

**Part B — a second APR source.**

- `fetchGatewayPoolAprs(chainId)` (`src/lib/data/exploreGateway.ts`) — a poolId → `{tvlUsd, aprPct}`
  map for a whole chain. It is `fetchGatewayPools` with everything discovery needs stripped out:
  no `resolvePoolKeyParams` (~180 keccaks per pool, and its output is already known to whoever holds
  the position), no stable filter, no `first`/`minTvlUsd` caps. A manager's pool must be findable
  whatever it trades and however small it is.
- `resolvePoolApr` (`src/lib/data/poolApr.ts`) — subgraph first, gateway second, with the window and
  the source travelling alongside the percentage. Pure, with the gateway loader injected, so it is
  testable without Next's cache.
- `/api/pool/[chainId]/[poolId]` now answers `{ pool, apr, poolError }`. `pool` is untouched and
  still subgraph-only — `liquidity` drives pool share and `days` drives the fee bars, and synthesising
  either from the gateway would turn "we don't know" into a confident wrong answer.
- `usePool` returns **two** capability flags. `hasFeeHistory` (subgraph) still gates the fee-bar
  panel; `hasApr` (`hasPoolDiscovery`) gates the APR. Collapsing them would have downgraded
  Arbitrum's honest "not indexed here" to a blank chart — there is a regression test for it.
- `PositionCard` renders through the existing `fmtAprWindow` → `2.70% APR · 24h`, and its tooltip now
  says the number describes the *pool*: a position outside its range earns nothing while it stays
  positive.
- `useAvgApr` follows the same gate and returns the window with the average; the Manager hero tile
  shows `9.25%` with `over 24h` beneath it and gained an `InfoHint`. That number had been explained
  nowhere in the product — only inside the agent skill's "three different APRs" note.

**Found while verifying, and fixed here.**

- *A failing subgraph took the gateway down with it.* Unichain was answering
  `bad indexers: … indexing_error` during this work, `fetchPool` threw, and the route's `try/catch`
  returned 502 before the fallback ran — recreating the exact dash this task removes, on the one chain
  that has a subgraph. The route now degrades the way `discoverPools` has since task_029: the pool
  fetch is caught separately, `poolError` rides along on a 200, and only a total loss is a 502.
  `usePool` folds `poolError` into `isError` so the fees panel says "source error" rather than
  "this pool is not indexed".
- *Panel copy that referred to the bug.* `PoolFeesPanel`'s no-source sentence ended "— the same reason
  APR shows a dash", which this task makes false. It now explains the real relationship: the APR
  comes from a source that reports one day of activity and no per-day history.
- `aprWindowSuffix` was split out of `fmtAprWindow` for surfaces whose label already says "APR" —
  without it the pool page reads "Fee APR: 4.11% APR · 24h". Applied there too.

## Verified

`npm run lint`, `npm run typecheck`, `npx vitest run --project app` — 59 files, 823 tests, green
(15 new: gateway APR map, `resolvePoolApr` source selection, the fees-panel regression,
`aprWindowSuffix`).

Live, against the production build on :3210 and the reported manager:

| Pool | poolId | Rendered |
|---|---|---|
| WBTC/USDC 0.30% | `0x70bf44c3a9…` | 2.70% APR · 24h |
| ETH/USDC 0.30% | `0x03df2300e8…` | 16.81% APR · 24h |
| ETH/USDC 0.05% | `0x864abca0a6…` | 7.15% APR · 24h |
| WBTC/USDC 0.05% | `0x80c735c5a0…` | 4.11% APR · 24h |

Avg APR tile: `9.25% / over 24h`. Fee-bar panel: still the honest "not indexed on this network"
sentence. Unichain (`/api/pool/130/0x77ea9d…`) returns a gateway APR plus `poolError`, proving the
degradation path — its subgraph is genuinely broken upstream right now.

Post-deploy:

```
curl -s $BASE/api/pools/8453 | head -c 200   # source:"subgraph", tried contains "subgraph", pools non-empty
curl -s $BASE/api/pool/130/0x77ea9d2be50eb3e82b62db928a1bcc573064dd2a14f5026847e755518c8659c9
curl -s $BASE/api/pool/42161/0x864abca0a6202dba5b8868772308da953ff125b0f95015adbf89aaf579e903a8
```

## Not done here

- `ManagerCard.tsx:89-90` still hard-codes `—` for Avg APR on the portfolio list; it never computed
  one (`docs/audit-2026-08.md:227`). Wiring it up needs the positions the card does not currently
  load.
- `e2e/visual.spec.ts:66` masks `.num`, so no visual snapshot can catch an APR regression. The unit
  tests are the only guard, by design.
