# task_040 — Pool fee bars (14 days)

Last step of the Advanced-mode visualization work. Turns `pool.days` — already fetched by the card and
until now collapsed to a single APR scalar and thrown away — into fourteen columns, at no new request.

Sequenced last deliberately: it is the only chart that is dark on the production chain. `config/subgraphs.ts`
carries ids for Unichain (130) and Base (8453) only, so on Arbitrum and Ethereum this panel shows a
sentence. Everything in 035–039 works everywhere.

## Why it is worth having anyway

It makes the APR checkable. "12.4% APR" is a very different claim when the fortnight is flat than when
it is one outlier and thirteen quiet days, and the card had no way to tell those apart. The gallery's
"one outlier" case is that difference drawn.

## What was built

- **`src/lib/charts/poolFees.ts`** — `poolFeeColumns` + `feesPanelState`.
  - The **order** is the most dangerous line in the feature: the subgraph returns
    `orderDirection: desc` (newest first), and a time-mirrored chart is both wrong and entirely
    plausible-looking. It sorts (rather than reverses) so it is correct for any input order, and the
    first test asserts oldest-first output from newest-first input.
  - `pct` is taken against the maximum **from a zero baseline**, never a truncated minimum — a
    truncated base would render the quietest real day as no bar, which reads as "zero".
  - `NaN`/negative `feesUsd` (a sparse row yields `Number("")`) becomes a zero day, never propagates.
  - `allZero` when nothing was earned: fourteen invisible bars read as a chart that failed to load, so
    the panel says the finding and keeps the zero rule visible.
  - Exactly one column carries `isMax`, so the chart gets exactly one direct label.
- **`src/lib/charts/aria.ts`** — `columnsLabel`. `title` must name *whose* fees these are; the card is
  otherwise wall-to-wall position-level numbers and "fees per day" among them reads as "my fees".
  Quiet days are called out because they render as no bar and are otherwise invisible.
- **`src/components/charts/ColumnChart.tsx`** — one hue for every column with only the newest at full
  strength (the stat-tile sparkline contract, not a value ramp — shading by height would encode length
  twice). Plus `ColumnTable`, an `sr-only` twin carrying every value, so nothing is gated behind hover.
  The hover target is the whole 24px slot, not the bar: a quiet day's bar is two pixels tall.
- **`src/components/manager/PoolFeesPanel.tsx`** — labels itself pool-level twice (title and aria) and
  links to `/pool/{chainId}/{poolId}`, which already renders the full daily table.
- **`PositionCard`** — `hasSource`/`isPending`/`isError` were already on `usePool` and ignored; all
  three are needed to keep the states apart.

## Two defects the live run caught

**1. `source-error` had to be split out of `not-indexed`.** The plan specified `isError → not-indexed`.
Run against the Unichain manager, `/api/pool` answered **502** with
`bad indexers: … BadResponse(no attestation: indexing_error)` — the subgraph's own indexers were
failing. The panel then said "This pool is not indexed by the analytics source yet", which points the
reader at the wrong problem and implies that waiting for their pool to be picked up will help, when the
breakage is upstream and has nothing to do with their pool. Now six states, and a failed query gets its
own sentence: "Daily fees are temporarily unavailable — the analytics source returned an error."

**2. The 24px mark cap was missing.** Slots are `flex-1`, so fewer columns means fatter ones: a young
pool with three days of history rendered three ~120px slabs. Capped at `max-w-[24px]`, three days read
as three columns with the leftover left as air, and a full fortnight still fills the 362px exactly
(14 × 24 + 13 × 2). Verified by measuring every slot in the DOM — one distinct width, 24px.

## Verification

`npm run lint`, `npm run typecheck` — clean. `npm run test:run`: **603 pass** (23 new). `npm run coverage`
clears the gate — 88.29% overall, `src/lib/charts` 100% lines / 97.29% branches, `poolFees.ts` 100/96.87.

Nine cases appended to the gallery (normal fortnight, quiet days, one outlier, young pool, all zero, and
all four not-ready states). Baselines updated, then re-run without `--update-snapshots`: 4 pass;
retail/advanced still byte-identical (`md5 54b03883…`). The `sr-only` tables carry 52 rows across the
ready cases, and the first/last slot titles confirm chronological order in the rendered DOM.

Live, both empty paths confirmed and correctly distinct:
- Arbitrum (42161) → "Daily fees are not indexed on this network — the same reason APR shows a dash."
- Unichain (130) → the 502 above, now → "temporarily unavailable … returned an error."

The `ready` path has no live confirmation: neither chain with a subgraph id served this pool during the
run (Unichain's indexers were erroring, and there is no manager on Base). It is covered by 19 unit tests
and five gallery states. **Worth re-checking on a healthy Unichain subgraph** — specifically that the
newest column is on the right and that the values agree with the table on `/pool/130/{poolId}`.

## Series status

035–040 complete. Still deferred, unchanged: the per-tick liquidity-depth histogram (needs
`ticks { tickIdx liquidityNet }`, only on two chains; a synthetic bell curve is forbidden), and anything
over time for *this position* — value, IL, time-in-range — which needs historical prices the pricing
layer does not have.

Also still outstanding from task 035: **the live-route visual baselines are stale** (dated 2026-07-07,
46/52 failing on master before any of this work). That re-baseline remains its own task.
