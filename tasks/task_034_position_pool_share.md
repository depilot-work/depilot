# task_034 — Position card: how much of the pool the position actually holds

Goal: answer, on the position card, "what share of this pool is mine?" — which is the same question as
"what share of the fees does this position earn on each swap?"

## Why

The card had no field for it, and the three nearest ones answer something else:

- `Liquidity` — the raw `L`. Its own hint says to use it for comparing positions, not as a quantity.
- `Capital efficiency` — how much deeper the position is than the same capital spread full-range. About
  concentration, not about this pool's depth.
- `Range width` — the hint even says a wider band "captures a smaller share of the fees on each swap",
  but never computes that share.

No new data was needed. `useManagerInfo.ts:97` already carries `liquidity` per configured pool out of
`UniLens.managerConfig` — that is `getLiquidity(poolId)` read on-chain, so it works on every chain with a
deployed lens and needs no subgraph — and `info.pools` was already in scope on the manager page.

## What it means, and what it deliberately does not claim

`getLiquidity` is the liquidity **active at the current tick**, not the total across the position's
range. So the figure is stated as the share at the present price:

```
share = L_position / L_pool_active        // only while the position is in range
```

`poolSharePct` (`src/lib/valuation.ts`, next to `feeAprPct`) enforces three rules, which is why it is a
tested function and not an expression in JSX:

1. **Out of range ⇒ `undefined`, not 0.** The position contributes nothing to the active liquidity, so
   there is no share — "0%" would be a different and wrong claim ("you own a negligible slice").
2. **The denominator is not padded.** The position's own `L` is already inside `getLiquidity`, so
   `ours / total` *is* the fee share; adding ours again would double-count.
3. **No pool read ⇒ `undefined`.** A chain without a lens, or a pool outside the manager's config, is not
   the same as owning none of it.

Arithmetic is in `bigint` with a 1e9 scale — `L` routinely exceeds 2^53, where `Number(a)/Number(b)`
silently drops bits. The result is capped at 100%: the two numbers come from one lens call, but a stale
or racing read must not render an impossible share.

A true share across the whole range would need per-tick `liquidityNet`; that is a different amount of
data and is not attempted.

## Where it shows

`Pool share` in the Advanced details grid of `PositionCard`, next to `Liquidity`. Formatting lives in
`fmtPoolSharePct` (`src/lib/format.ts`): `—` when there is no share to state, `<0.01%` rather than
`0.00%` for a real but tiny slice of a deep pool. The hint (`positionHints.ts`) says what the denominator
is and why the number moves.

The manager page builds a `poolId → liquidity` map from `info.pools` and passes the matching entry down.

### One trap worth keeping

The field passes `inRange(p)` into `poolSharePct` instead of the `ok` const two lines above it. That is
not an oversight. Handing the React Compiler a value already bound from `p` into an opaque call makes it
assume `p` may be mutated; it then refuses to preserve the manual dependency list of the neighbouring
`il` `useMemo` and drops the whole component out of compilation — four `react-hooks/preserve-manual-
memoization` errors, and `npm run lint` fails. Recomputing the comparison costs a single integer compare.

## Verification

```bash
npm run lint && npm run typecheck && npm run test:run   # 483 tests
```

`poolSharePct` tests cover: equal liquidity ⇒ 100%; out of range ⇒ `undefined`; missing or zero pool
liquidity ⇒ `undefined`; empty position ⇒ a real 0; a share of one part in ten million that must not
round to zero; precision at ~1e27 where `Number` division drifts; and the >100% clamp.
`fmtPoolSharePct` covers the `—` / `<0.01%` / `0%` branches.

By hand: on a manager with an open position in Advanced mode, `Liquidity` divided by
`getLiquidity(poolId)` (StateView, or `UniLens.managerConfig`) must equal the percentage shown; a
position whose price has left its range must show `—`.

## Also in this task

`tasks/task_031_pool_picker_tvl_apr_window.md` claimed `fetchPool()` has "no consumers anywhere in the
repo". It does — `api/pool/[chainId]/[poolId]` → `usePool` → `PositionCard`, feeding the position's fee
APR. The claim came from grepping function names that do not exist. Corrected in place with a note;
commit `82d9bc0` carries the same wrong sentence in its message and is already on master, so its history
is left alone.
