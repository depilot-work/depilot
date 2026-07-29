# task_030 — Adopt the new contract getters (BLOCKED on the contracts release)

Backlog item. **Do not start until the new `uniswap-smart-wallet` release is deployed** — see
*Preconditions*. Until then the frontend behaves exactly as it does today and nothing here is actionable.

## What shipped on the contract side

`uniswap-smart-wallet` task_042 (#42, branch `task/042-operator-list-lens`, commit `d8e9148`, not yet
pushed/deployed) adds three reads that this repo currently works around:

| New read | Replaces the workaround in |
|---|---|
| `SingletonNFTOwned.operatorCount()` / `operatorList(i)`, aggregated by `UniLens.operators(manager)` | `src/lib/data/operators.ts` — `fetchOperators` folds the whole `OperatorSet` log history from the factory deploy block, chunking by 10k blocks when the RPC refuses the range |
| `UniLens.oracleStatus(manager)` | `mcp/reads.ts:89-111` — `priceOracle()` then `maxDeviationBps()` as two dependent round-trips, with no visibility into per-currency feeds |
| `StableLPManager.rangeOf(poolId)`, aggregated by `UniLens.stableRanges(manager)` | `src/lib/planner/rangeGuard.ts` + `src/lib/planner/allocate.ts:129` — the position bounds are knowable only where a position already exists |

## Preconditions (none of this works before them)

1. `UniLens` redeployed on all 5 chains (1, 130, 1301, 8453, 42161) and the addresses updated in
   `src/lib/contracts.ts` — same drill as the frontend side of task_040.
2. A **new `StableLPManager` implementation** deployed, added to the factory allowlist
   (`LPManagerFactory.setImplementation(newImpl, true)`), and `impl` updated per chain in
   `src/lib/contracts.ts:24`.

Precondition 2 matters more than it looks: managers are EIP-1167 clones bound to a fixed implementation,
so `operatorList` / `rangeOf` exist **only on managers created after that deploy**. Every manager in
production today will never have them.

## Work

### 1. Operators — fast path with a permanent fallback

`src/lib/data/operators.ts` and `mcp/reads.ts:114`. Try `lens.operators(manager)` first; on revert (an
old manager, or a lens without the function) fall back to the existing `fetchOperators` log fold. Keep
`fetchOperators` and its tests — this is **not** a migration, both paths are permanent.

Consumers needing no change if the function signature holds: `src/hooks/useOperators.ts`, the operators
page, and the `list_operators` MCP tool.

### 2. Oracle status — one call instead of a dependent chain

`mcp/reads.ts` `oracleStatus()` and `src/components/manager/OracleSection.tsx`. `UniLens.oracleStatus`
returns `{oracle, isChainlinkLike, maxDeviationBps, sequencerUptimeFeed, sequencerGracePeriod, feeds[]}`
with one entry per managed currency (index-aligned to `managerConfig(...).managed`).

The win worth surfacing in the UI/MCP: `feeds[i].aggregator == 0` is exactly why an operator swap reverts
`OperatorSwapUnverified`. Today that is only discoverable by burning the gas. Show it as a pre-flight
diagnosis on the manager's oracle section and in the MCP `oracle_status` output.

`isChainlinkLike == false` ⇒ a non-Chainlink `IPriceOracle`; render only the address, the other fields
are meaningless. Keep the current two-step read as the fallback for old lens deployments.

### 3. Position bounds — restore the slippage floor and the range warning

This closes the two degradations that **task_023 accepted deliberately** (read it first — it explains
why each was the right call at the time):

- `src/lib/planner/allocate.ts:129` — `estimateLiquidity` returns `0n` when the bounds are unknown, so
  `minLiquidity = 0` goes on-chain. With `lens.stableRanges` the bounds are known before the first
  `allocate`, so a real floor can be sized.
- `src/lib/planner/rangeGuard.ts` — `isTickOutsideRange` stays silent on an unknown range (correctly:
  a warning that fires on missing data is worse than none). With known bounds the out-of-range warning
  can finally fire for a pool with no open position.
- `src/components/manager/AllocRow.tsx:218` — the "no minimum-liquidity floor is sent" disclaimer hides
  when the bounds are known.

Source order: `lens.stableRanges(manager)` → existing `positionRanges(positions)` → unknown. **Do not
delete the unknown branch**; on every manager in production today it is the only branch that runs.

Watch the wording while editing: a pool has no range. These are the bounds the *manager holds its
position between* in that pool — task_023 §"Naming" and the contract-side natspec now both say it this
way.

## Note for whoever picks this up

task_023 §"Why we are not fixing this on the contract side" **rejected `rangeOf(PoolId)` by name**. It was
added anyway in task_042, on the argument that the getter can only ever be introduced at
implementation-deploy time — skipping it keeps every manager created before the *next* deploy permanently
blind, whereas the EIP-170 headroom it costs (95 B of 577) can be recovered other ways. task_023's own
reasoning (a getter never helps retroactively) is what makes adding it earlier rather than later the
cheaper option. Both facts should be on the table if this gets revisited.

## Verification

1. On a **newly created** manager, before any `allocate`: the Allocate tab shows no "floor not applied"
   disclaimer and the built `AllocLeg` carries a non-zero `minLiquidity`.
2. On an **existing production** manager (e.g. arbitrum): behaviour identical to today — log-folded
   operators, no floor, no range warning. Nothing regressed.
3. Operators page and `list_operators` return the same set via the lens as via the log fold, on a
   manager where both paths work.
4. `npm run test:run`, `npm run lint`, `npm run typecheck`; MCP subpackage build (see the CI note about
   the TS subpackage in task_018).
