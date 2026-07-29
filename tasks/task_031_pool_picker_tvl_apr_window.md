# task_031 — Pool picker: show TVL, and say what window the APR covers

Goal: make the pool rows in the create flow decidable. They showed a fee and a bare "% APR", which is
not enough to choose a pool and — worse — silently meant different things on different networks.

Screenshot of the result: `task_031_pool_picker.png`.

## Why

**TVL was missing where it mattered.** `CreateManagerModal` (the live create flow, opened from
`ManagersHub`) rendered pair + fee + APR. `tvlUsd` was already on every `PoolCandidate` and is already
the sort key — it was simply not drawn. Without it a headline APR is unreadable: 40% on $3k of TVL is
noise, not yield. (The older `/create` and `/create/volatile` pages had the mirror-image gap — TVL but
no APR.)

**The same "% APR" was two different numbers.** Depending on which discovery source answered:

| Source | Chains | How `aprPct` is derived |
|---|---|---|
| V4 subgraph | Unichain 130, Base 8453 | mean of `poolDayData` over **up to 7 days** (`pools.ts:199`) |
| explore gateway / ExploreStats | Ethereum 1, Arbitrum 42161 | **1-day** volume × the *effective* fee (`exploreGateway.ts:147-150`) |
| gateway / `topV4Pools` | fallback surface | no volume ⇒ no APR at all |

Nothing in the UI distinguished them, so a jumpy 24h figure and a smoothed 7-day figure sat in the same
column looking equally solid.

## What changed

**`PoolCandidate.aprWindowDays`** (`src/lib/data/pools.ts`) — how many days of fees `aprPct` averages.
Set at all three mapping sites. In the subgraph branch it is **`days.length`, not the constant 7**: a
pool that has existed for three days returns three points, and that is precisely when the reader most
needs to know the number is thin.

**`fmtAprWindow(aprPct, windowDays)`** (`src/lib/format.ts`) — the one place the pair is rendered:
`1.83% APR · 7d`, `12.50% APR · 24h`, `— APR` when there is none. A one-day window reads `24h`, matching
how the rest of the app spells it.

**All three pickers now show the same four things** — pair, fee, APR + window, TVL:
`src/components/CreateManagerModal.tsx`, `src/app/create/page.tsx`, `src/app/create/volatile/page.tsx`.

**One `InfoHint` above the list** (modal) explains the methodology: APR is an estimate, it is
fees/TVL over the stated window, the window depends on the network's data source, and gateway networks
price it off the fee actually charged rather than the static tier.

### Two constraints worth remembering

- **A pool row is a `<button>`.** `InfoHint` is also a button, so it cannot go inside a row — nested
  buttons are invalid HTML and swallow the row's click. Hence one hint above the list, and only a short
  `· 7d` suffix inside the row.
- **The hint sits outside the scroll container.** The list is `max-h-[260px] overflow-y-auto` and
  `InfoHint`'s popup opens upward, so inside it would be clipped.

## Verification

`npm run test:run` (377 passing, incl. new `fmtAprWindow` cases and window assertions in
`pools.test.ts` / `exploreGateway.test.ts`), `npm run lint`, `npm run typecheck`.

Rendered against live gateway data on Ethereum: `USDC/USDT · 0.0100% · 6.13% APR · 24h · $684.20k`.

Note for whoever runs the visual harness: the mock wallet connects to `SUPPORTED_CHAINS[0]`
(Unichain Sepolia), which has no pool index, so `npm run shot /create` alone renders an empty list —
the chain has to be first in that array for a local screenshot with real pools. CI does not run the
Playwright suite (`.gitlab-ci.yml` typechecks `e2e/**/*.ts` only), so the `/create` baselines in
`e2e/visual.spec.ts-snapshots/` are now stale by one row and need `npm run test:visual:update` next
time someone uses them.

## Deliberately not done

Volume / turnover, price deviation from parity, pool age and tx count, and an expandable per-pool
detail. The last one has a ready-made source: `fetchPool()` in `src/lib/data/pools.ts:253` returns 14
days of volume/fees/TVL plus `txCount`, `createdAt`, `tvlToken0/1`, `token0Price` and `tick`. Note most
of those are subgraph-only, i.e. 2 of 5 networks.

> **Correction (task_034).** This section originally claimed `fetchPool()` had "no consumers anywhere in
> the repo". That was wrong, and so is the same sentence in commit `82d9bc0`'s message. It is called by
> `src/app/api/pool/[chainId]/[poolId]/route.ts` → `src/hooks/usePool.ts` → `PositionCard`, where
> `pool.days` already drives the per-position fee APR. The claim came from grepping names that do not
> exist (`fetchPoolDetail`, `poolDetail`) instead of `fetchPool`. What is genuinely unused of that
> payload is the rest of it — `txCount`, `createdAt`, `tvlToken0/1`, `token0Price`, `tick` and the daily
> series beyond the APR average.
