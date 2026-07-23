# task_014 — Volatile Allocate rebuild + on-demand position history/IL

Heavy half of the "manager UI improvements" work (companion to task_013).

## Scope

### Volatile Allocate — per-pool tile layout, multi-position (Area B)
Replace the dropdown-based single-pool/single-position flow with a Stable-like per-pool tile UI that
supports multiple positions per pool and a real equilibrium Optimize.

```
Pool  USDC / WETH  0.05%
 ├ Top up  #a3f2  [range 2980–3120]   $ [____] MAX
 ├ Top up  #77b1  [range 2900–3200]   $ [____] MAX
 └ Open new  ▸range 3000–3100 (edit)  $ [____] MAX
Pool  USDC / WBTC  0.30%
 └ Open new  ▸range ...               $ [____] MAX
[✨ Optimize]           [Allocate all]
```

- Each filled row → one `VolatileAllocLeg`; all filled rows batch into a single `allocate(legs[])`
  (hook + contract already accept a leg array). No on-chain change.
- **Create:** `src/lib/planner/volatileAllocPlan.ts` (`deriveVolatileAllocationPlan` + row/plan types +
  `dupSalts` guard), `src/lib/planner/optimizeVolatileAllocate.ts` (two-phase value water-fill,
  pre-swap Phase B), `src/components/manager/VolatileAllocRow.tsx`,
  `src/components/manager/VolatilePoolTile.tsx`.
- **Modify:** `src/components/manager/VolatileAllocate.tsx` → orchestrator (lift amounts/rows/ranges,
  fetch all pools' liquidity + positions + prices, render tiles, real Optimize, batch bar).
- **Reuse unchanged:** `buildVolatileAllocRow`, `saltForRange`, `rangeMatchesPosition`,
  `planVolatileAllocLeg` (`src/lib/planner/volatileAllocate.ts`); `useVolatileAllocate`,
  `usePortfolio`, `usePricesUsd`, `usePoolsLiquidity`, `usePoolSlot0`; `RangeSlider`, `IdleSummary`,
  `OptimizeChip`, `TokenGlyphStack`, `rangeAroundTick`.
- Guards: RangeMismatch (top-up rows pinned to the position's exact range + salt), salt collision
  (`dupSalts` blocks submit), out-of-range pools (disabled + skipped by Optimize), over-spend across
  shared token buckets (aggregated `over` → IdleSummary + disabled submit).

### On-demand position history + Impermanent Loss (A6)
A "Load history" button (fires only on click, no auto RPC) in the position Advanced section.

- **Create:** `src/hooks/usePositionHistory.ts` — salt-filtered `getLogs` for `FeesCollected`,
  `Reinvested`, `Recentered` (the only salt-keyed events); resolve block→time via `getBlock`; recover
  the open event by scanning `Allocated` + decoding `allocate` calldata for the matching salt.
- **IL (approximate, labeled "≈"):** entry price via archival `StateView.getSlot0(poolId)` at the open
  block (tier 1) or `allocate` calldata `amount*Desired` (tier 2 fallback); compare vs HODL of the
  entry basket using current amounts from `UniLens.position`.
- **Dependency:** tier-1 IL needs an archival RPC on the target chain; verify and degrade to tier-2
  with a clear label otherwise.
- **Modify:** `src/components/manager/PositionCard.tsx` — the collapsible history/IL panel.

## Verification
- `npm run typecheck` / `lint` clean; unit tests for `deriveVolatileAllocationPlan` and
  `optimizeVolatileAllocate` (over-spend, dupSalts, equilibrium split, Phase B, out-of-range skip).
- Screenshots: per-pool Allocate tiles + Optimize fill; position "Load history" timeline + ≈IL.
