# task_189 — The Graph to reserve, the Uniswap gateway first, no 14-day averaging

## Symptom
On 2026-10-22 the The Graph API key started answering `auth error: payment required for subsequent
requests for this API key` on all four subgraphs (1, 130, 8453, 42161). Nobody is paying for it. The
app was built Graph-first:
- discovery (`/api/pools`) asked the subgraph first and fell back to the gateway on every cycle;
- `/api/pool` and the pool page asked the subgraph first for the pool record, its 14 daily rows and the
  APR, with the gateway as a fallback for the APR and a few facts only;
- the position card's 14-day fee bars had no source but the subgraph. With the key refused they read
  "Daily fees are temporarily unavailable — the analytics source returned an error." That sentence is
  false: nothing comes back by waiting;
- the APR carried a 14-day average (`avgPct`) beside the 24h figure on the manager hero tile, the
  position card tooltip, the pool page ("Fee APR · 14d avg") and the shelf (`aprAvgPct`). Only the
  subgraph could produce it;
- `/api/health` listed `subgraph:1/130/8453/42161` in `failed[]` permanently. The external synthetic
  checker raises a 🟡 for any `"ok":false,"critical":false` check that stays red for over an hour.

## Owner's decision (2026-10-22)
- Do not remove The Graph. Move it to **reserve**: the Uniswap gateway (`interface.gateway.uniswap.org`)
  is the primary source wherever it can answer. The subgraph is asked only when the gateway has no
  answer, and only with a key configured. The key plumbing stays, so paying again later just works.
- "Use the Uniswap API everywhere possible."
- No 14-day averaging. The APR is the 24h figure from the gateway.

## Evidence
- `curl -X POST https://gateway.thegraph.com/api/$THEGRAPH_API_KEY/subgraphs/id/EpEZ…RBWW -d '{"query":"{_meta{block{number}}}"}'`
  → HTTP 200 `{"errors":[{"message":"auth error: payment required for subsequent requests for this API key"}]}`.
- The gateway's GraphQL (`/v1/graphql`, same headers as ExploreStats, no key) has a per-pool query:
  `v4Pool(chain, poolId)`. It returns `tickSpacing`, `feeTier` (the effective fee), `createdAtTimestamp`,
  `txCount`, `totalLiquidity`, `cumulativeVolume(duration: DAY)`, `token0Supply`/`token1Supply`, `hook` and
  `historicalVolume(duration: MONTH)`. The last one gives **daily** buckets at 00:00 UTC (WEEK gives
  6-hour ones). Checked on Arbitrum ETH/USDC 500 (`0x864a…03a8`), Base ETH/USDC 3000 (`0xe070…b7eb9`)
  and Unichain ETH/USDC 500 (`0x3258…39d9`). An unknown id answers `v4Pool: null` beside a GraphQL
  "internal server error". The gap analysis said fee bars had no gateway source. This query is one.
- ExploreStats on Base answers V4 pools again (37 hookless on the volatile shelf, 2026-10-22).
  `topV4Pools(BASE)` answers `[]`.

## Fix
- `src/lib/data/exploreGateway.ts`: `fetchGatewayPool(chainId, poolId)` reads `v4Pool` and returns a
  `GatewayPoolDetail`:
  - the pair, decimals, `hooks`, `tickSpacing`;
  - `fee` = the PoolKey fee verified against the poolId (`verifyPoolKey`; 625 → 500/10). Absent when
    no key reproduces it, so the effective fee is never printed;
  - `feeTier` (effective), TVL, token amounts, 24h volume, `aprPct` (same formula as ExploreStats);
  - `txCount`, `createdAt`;
  - `days`: 14 daily rows, newest first, with fees = volume × effective fee. Today is still filling,
    as it was in the subgraph's rows.

  Null means "not listed". A thrown error means "did not answer". Budget: 5 s.
- `src/lib/data/discover.ts`: ExploreStats → `topV4Pools` → subgraph (only with `v4SubgraphUrl`). When
  nothing answers, the error thrown is the gateway's, not the reserve's. Removed with the reversal:
  - the negative-TVL backfill (`negativeTvlBackfill`, `fetchNegativeTvlPoolIds`, `carryBackfill`,
    task_126/157). It filled the subgraph shelf from the gateway, and the reserve is asked only when the
    gateway has nothing;
  - the subgraph-over-gateway carry (`carrySubgraph`, task_164).
- `/api/pools/[chainId]`: logs `discovery.reserve.served` (durable sink) when the reserve served a shelf.
- `src/lib/data/poolApr.ts`: `resolvePoolApr` order is now:
  1. the ExploreStats map (the same number as the shelf);
  2. the per-pool gateway figure (new optional 5th argument `{ gatewayPct }`; old callers compile
     unchanged);
  3. the subgraph's last complete day.

  `avgPct` / `avgWindowDays` are gone. Also gone: `feeAprWindowAvg` / `FEE_AVG_WINDOW_DAYS`
  (`valuation.ts`) and `aprAvgPct` / `aprAvgWindowDays` (`PoolCandidate`).
- `src/lib/data/poolView.ts`: `loadPoolView` takes `loadGatewayPool` and, for tests, `reserveOn`. When the
  gateway knows the pool, `facts` and `days` come from it and `loadPool` (the reserve) is **not called**.
  Otherwise the reserve is asked if a key is configured. The view carries:
  - `days` / `daysSource`;
  - `gatewayError`;
  - `reserve: "off"` when there is no key or a refused key (payment required / auth error) — the
    reserve is not answering because it is switched off;
  - `reserve: "failed"` for any other error.

  `feeHistoryUnavailableCopy` / `poolUnavailableCopy` name Uniswap's pool analytics first and the backup
  second, and say "the backup index (The Graph) is off" when it is. They never say "temporarily".
- `/api/pool/[chainId]/[poolId]`: same view with `loadGatewayPool` (cached 5 min per pool). New wire
  fields, all additive: `days`, `daysSource`, `gatewayError`, `reserve`. `pool` is null on a healthy day.
- Fee bars (`usePool`, `PositionCard`, `lib/charts/poolFees.ts`, `PoolFeesPanel`):
  - the panel's source is now "the gateway serves the chain or a subgraph is configured"
    (`hasPoolDiscovery`), not "a subgraph is configured";
  - `feesPanelState` takes `gatewayFailed` and `reserve`;
  - the sentences live in `feesPanelEmptyCopy`, e.g. "Uniswap's pool analytics does not list this pool,
    and the backup index (The Graph) is off, so there is no daily fee history for it here."
- Pool page (`src/app/pool/[chainId]/[poolId]/page.tsx`): the gateway card is the primary card.
  - Stats: TVL, Fee APR · 24h, Volume 24h, Fees 24h.
  - Details: token amounts, tick spacing, tx count, created, hooks. A field is shown only when known.
  - Below that, the gateway's day table (no TVL column — the gateway has no per-day TVL).
  - The reserve's full card (`PoolCard`) shows only when the gateway does not know the pool. It no
    longer has "Fee APR · 14d avg", and its headline prefers the gateway's APR.
  - Price, current tick and liquidity are not on the gateway card. They come from the chain in
    task_191.
- 14-day averaging removed everywhere:
  - manager hero tile ("over 24h" only);
  - position card APR tooltip;
  - `positionHints` (`avgApr`, `poolFees`);
  - landing FAQ and `public/llms-full.txt` (kept identical, `landing.test.ts`).
- `/api/health`: `probeSubgraph` reports the reserve. The check is always `ok: true`, carries
  `reserve: true`, and its `detail` is one of:
  - `reserve: indexed to block N`;
  - `reserve, off: gateway: auth error: payment required…`;
  - `reserve, failing: …`.

  So it stays out of `failed[]`, out of `health.probe.failed`, and out of the synthetic checker's
  non-critical alarm. The old verdict is `probeSubgraphSource`, unchanged and tested as before.
- Copy and comments: `NoPoolsFound` calls the subgraph "the backup Uniswap v4 index (The Graph)". Stale
  comments fixed in `config/{discovery,subgraphs}.ts`, `usePoolDiscovery`, `ChartFrame`, the manager
  page ("undefined off Unichain — subgraph-only") and the `/api/pool(s)` routes.
- Visual fixtures:
  - `e2e/fixtures/pool-page.json` re-recorded as the gateway view of Arbitrum USDC/USDT 500;
  - the 14 `/api/pool/…` bodies in `e2e/fixtures/visual-api.json` re-recorded from the new route, so
    the position cards show gateway fee bars;
  - `e2ePoolPage.ts` reads either shape.

## Not moved to the gateway, and why
- **Per-day TVL** (the reserve card's day-table TVL column). The gateway has no per-day TVL. The
  gateway's day table leaves the column out.
- **Pool `liquidity`, current tick and price** on the pool page. The gateway's `v4Pool` has none of
  them. They are on-chain reads (StateView), which is task_191.
- **The subgraph shelf's richer stable list.** On 2026-10-22 the stable shelf is 1 pool via the gateway
  on Base and 6 on Ethereum. Before 2026-10-22 the subgraph listed 8 on Base. This is the owner's
  trade, not a bug: the subgraph is unpaid. The volatile shelves are 37–50 from the gateway.
- Nothing in `insight/` or `mcp/` was changed: task_190 moves insight's pool ranking to the gateway.
  It can use `fetchGatewayPool`.

## Tests
- `exploreGateway.test.ts` (`fetchGatewayPool`):
  - the live-shaped record;
  - 625 → fee 500;
  - 14 days newest first;
  - the request shape;
  - null on `v4Pool: null`;
  - no request off-chain or for a non-V4 id;
  - throws on 503;
  - no fee when nothing reproduces the id.
- `discover.test.ts`:
  - the gateway answers → the subgraph is never asked, even with a key;
  - the reserve is asked only when both gateway surfaces are empty;
  - no key → never asked;
  - ExploreStats 503 → the reserve serves; the reserve refused too → the gateway's error is thrown;
  - probe order `explore, topV4, subgraph`.
- `/api/pools` route: `discovery.reserve.served`, quiet on a gateway shelf, no carry.
- `poolApr.test.ts`: the gateway wins over a subgraph record, no `avgPct`, the per-pool figure,
  map-over-per-pool.
- `poolView.test.ts`:
  - the reserve is not called when the gateway knows the pool;
  - the ExploreStats APR wins;
  - the reserve takes over when the pool is not listed;
  - `reserve: "off"` without a key and on "payment required";
  - the copy forks.
- `poolFees.test.ts`: `gatewayFailed` / `reserve` states, the copy, no "temporarily".
- `health.test.ts`: the reserve check is green in all three states with the right `detail`, and is
  kept out of `failed` and the log. The source verdict tests run on `probeSubgraphSource`.
- `aprWindow.test.ts`, `valuation.test.ts`, `pools.test.ts`: no average on any surface.

## Real data (local `next start`, 2026-10-22, the key refused)
- `/api/pool/42161/0x0958…a722` → `pool: null`, `apr.source: "gateway"`, 14 `days`, `daysSource:
  "gateway"`. No Graph request.
- `/api/pools/8453` → `source: "gateway"`, `tried: ["explore"]`; `?stableOnly=false` → 37 pools.
- `/api/pools/1` → 6 pools via the gateway.
- `/api/health` → `ok`, `failed: []`, each `subgraph:N` = `reserve, off: gateway: auth error: payment
  required…`.

## Verify after deploy
- `curl -s https://unisafe.envelop.is/api/health | jq '.failed, (.checks[]|select(.name|startswith("subgraph")))'`
  → `[]`, and four `reserve, off: …` checks with `ok: true`.
- A position card on Arbitrum shows 14 fee bars, not "temporarily unavailable".
- `/pool/42161/<poolId>` shows Volume 24h, Fees 24h, Tx count, Created and a day table without TVL.
- `npm run check:pools -- --base=https://unisafe.envelop.is` → every chain's `source` is `gateway`.
- qa-workspace `quality/checklists/prod.md` still has rows for `subgraph:<chain>` going red. Under this
  task those checks never go red, so the rows need updating there. That is a separate repo, not
  changed here.
