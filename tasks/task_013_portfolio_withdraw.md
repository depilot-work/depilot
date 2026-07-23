# task_013 — Manager Portfolio polish + Volatile Withdraw fix

Low-risk half of the "manager UI improvements" work. The heavy Volatile Allocate rebuild and the
on-demand history/IL panel are split into task_014.

## Scope

### Portfolio page (`src/app/manager/[chainId]/[address]/page.tsx`, `PositionCard.tsx`)
1. **Network badge → icon.** Show a network icon (reuse `ChainIcon` from `NetworkSelector.tsx`)
   beside the short chain label in the hero pill.
2. **Owner out of the tile.** Move Owner out of the 4-tile grid; render it as a text line with a
   `CopyButton`. Fill the freed 4th tile with **Positions** (open-position count).
3. **Avg APR.** Wire the hero "Avg APR" tile to the position-value-weighted mean of per-position fee
   APR (`feeAprPct` + `usePool`). Shows `—` when no position has pool analytics (V4 subgraph is
   Unichain-only, so ETH/Arbitrum/Base stay `—` — expected).
4. **Green dash.** The `—` under a position's USD size is the fee APR; relabel the empty state as a
   muted `APR —` with a tooltip so it reads as intentional (same subgraph-coverage cause as #3).
5. **Advanced metrics** (cheap, from `PositionView`, no extra RPC): Range width (±%), Capital
   efficiency ×, Value split %.

### Volatile Withdraw (`src/app/manager/[chainId]/[address]/withdraw/page.tsx`)
6. **`Withdraw all` idle gate.** `executeAll()` already closes all positions across all pools and
   sweeps idle — but unconditionally. Gate the idle sweep on `!sameAsManager` so a target = manager
   skips the pointless idle self-transfer (idle-only + manager target ⇒ no-op).

## Out of scope (→ task_014)
- Volatile Allocate per-pool tile redesign + Optimize.
- On-demand position history + Impermanent Loss panel.

## Verification
- `npm run lint` / `tsc` / `prettier --check` clean.
- Screenshots: hero (icon, owner text, Positions tile, Avg APR), position Advanced metrics.
- Withdraw all: target = wallet sweeps idle; target = manager skips idle.
