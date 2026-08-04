# task_048 — Optimize on a volatile manager plans a batch it cannot fund

## Why

Reported against [manager 0x6072…264b on Arbitrum](https://unisafe.envelop.is/manager/42161/0x60723973abf3bbc2ce7eb4400b728390d55e264b/allocate):
pressing **Optimize** fills the pool tiles and the page immediately blocks with

> Planned amounts exceed idle for ETH, WBTC. Reduce the inputs or deposit more.

The guard is right — the batch really is unfundable. It is **Optimize** that produced an infeasible
plan. Reproduced against the live state (idle ETH `105660262193817` / USDC `513418` / WBTC `335`,
prices from `/api/prices/42161`, pool liquidity from the lens) by driving the real
`optimizeVolatileAllocate` + `buildVolatileAllocRow`:

```
optimize:  ETH/USDC 0.05% $0.16 | WBTC/USDC 0.05% $0.37 | WBTC/USDC 0.3% $0.05 | ETH/USDC 0.3% $0.33
rows:      used0=41710000000000  used0=194  used0=382122091  used0=85360000000000
ETH:  consumed=127070000000000  idle=105660262193817  → over by 20.3%
WBTC: consumed=382122285        idle=335              → over by 1_140_662×
```

Two independent defects, both live for every volatile manager.

### A. `parseUnits` is handed a number in exponential notation

`volatileAllocate.ts` sized every side through `Number → toString → trimDecimals → parseUnits`:

```ts
const need0 = parseUnits(trimDecimals((half / p.price0).toString()), p.dec0);
```

For the WBTC/USDC 0.3% row at `usd = 0.05`: `half / price = 0.025 / 63461.38 = 3.939403555219842e-7`.
JavaScript switches to exponential notation below `1e-6`, and `trimDecimals` only splits on `"."`:

```
"3.939403555219842e-7" → trimDecimals → "3.939403" → parseUnits(…, 8) = 393940300 → ×0.97 = 382122091
correct:                                                                        39 →         lp0 = 37
```

Off by **10 327 624×**. The trigger is `usd / price < 1e-6` — WBTC below $0.127 of deploy, ETH below
$0.0037 — and it also hits `swapAmountIn` on both pre-swap branches.

The same line carried a second defect with no exponent involved: the 6-fractional-digit cap is coarser
than an 8-decimal token, so `trimDecimals("0.00000039")` is `"0.000000"` → **0**. Any sub-1e-6 WBTC
amount silently rounded to nothing.

### B. Optimize plans against shared buckets, rows size against the whole idle

`optimizeVolatileAllocate` runs two phases. `fillBalanced` is correct: the two ETH pools together get
exactly `2 × idleETH` of USD, each drawing half per side, so the ETH bucket lands exactly on idle.
Then `fillSingleSided` hands the **leftover USDC** ($0.104) to pools whose partner bucket is exhausted,
on the assumption that the row will fund it **single-sided** — swapping half the USDC into ETH in-pool.

`buildVolatileAllocRow` never does that, because it decides swap-vs-no-swap against the **full idle**
of each token, independently in every row:

```ts
const val0 = p.price0 * Number(formatUnits(p.idle0, p.dec0)); // the WHOLE idle, not this row's share
if (val1 + EPS < half && val0 > half + EPS) { … }
```

Both ETH rows see `val0 = $0.196 > half` ($0.08 and $0.165), both take the no-swap branch, and both
draw ETH from idle: `0.0776 + 0.16 = $0.238` against `$0.196` of ETH. The accounting has the same
flaw in the other direction — on the pre-swap branch a row books `used1 = p.idle1`, *all* of the
deficit token's idle, so two rows sharing a token double-count the entire balance.

A single-pool sizing model was being applied N times to shared buckets.

### C. A capped pre-swap left the row short, and said nothing

Found while fixing B, but reachable today without it: the pre-swap can only move what the surplus side
holds, so `swapUsd = Math.min(half - val, surplus)` leaves a row asked for more than its two sides are
worth **short of its LP need**. The row nonetheless booked `used = idle` on the deficit side — "all of
it, the swap covers the rest" — which is true only when the swap wasn't capped. So the overspend guard
saw nothing, the leg went out with an `amount*Desired` the settle could never cover, and it minted
under `minLiquidity` → revert. Reproducible before this task by typing $0.90 into one row of a manager
holding $0.71: no `over`, no warning, a failing transaction.

Fixing B alone would have made C *more* reachable — smaller slices, more capped swaps — so it is fixed
here: a blocked button must not become a failed transaction.

## What was done

### Fix A — exact fixed-point sizing

New `src/lib/planner/units.ts`:

```ts
export function usdToUnits(usd: number, price: number, decimals: number): bigint
```

USD → base units through a `bigint` at a 1e12 ratio scale: no string round-trip, no exponent, no
6-digit cap, always floors (an amount input must never round up past the balance). Replaces all four
call sites in `volatileAllocate.ts` and the `$1`-par pair in `allocateRow.ts`; `trimDecimals` is gone.

### Fix B — a disjoint slice of idle per row

New `src/lib/planner/idleBudget.ts` — `splitIdleAcrossRows` divides idle among the rows that draw it
and hands the untouched residual to the rows that are still empty (so **MAX** on an empty row offers
what is genuinely left, not what another row has already claimed). `VolatileAllocate` computes it from
`amounts` — a pure function of user input, so no feedback loop with the derived rows — and
`idle0`/`idle1` now reach each row as its own slice rather than the manager's whole balance.

The slice has to be **worth what the row deploys** — a row funded below its own figure caps its
pre-swap and walks straight into defect C — and which token pays for which row is a flow problem, not
an ordering. Every greedy rule strands a bucket on some shape; the scarcest-first one this started as
splits a shared stablecoin between two rows and only afterwards discovers that one of them had an
exclusive bucket covering its own share, leaving the other short while the exclusive one sits unused
(caught in review: pools WBTC/USDC + ETH/USDC over idle WBTC $100 / ETH $50 / USDC $100 blocked on
"exceeds idle for USDC"). So the split runs an **integer max-flow** from token supplies to row demands
in micro-dollars — Edmonds–Karp over a graph of a handful of nodes. It funds every row that can be
funded, and when the batch asks for more than the manager holds it maximises what is funded and leaves
the rest visibly short for the guard.

`RowIdleBudget` also carries `max0`/`max1` — the slice **plus** the idle no row has claimed. Sizing
uses the slice; the MAX button uses the ceiling. Offering the slice as MAX would hand back the figure
already typed, since the slice is sized to exactly that.

Only rows that actually emit a leg count as a claim. An amount can outlive its row — dragging the
range until the live price falls outside it blanks the input but keeps the state, and a pool whose
price hasn't loaded renders no row at all — and a stale figure would go on reserving idle nothing is
going to spend.

That restores the invariant the plan needs: in every branch of `buildVolatileAllocRow`,
`used ≤ slice`, so `Σ used ≤ idle` by construction and Optimize can no longer produce a plan the
`over` guard blocks.

### Fix C — an under-funded row books its real need

`buildVolatileAllocRow` now tests whether the deficit side, after the capped swap, actually reaches
its LP need (`val + swapUsd·(1 − fee) ≥ 0.97 · half` — the same 97% the LP amounts use, so the settle
buffer is what absorbs the rounding). When it doesn't, the row books `lp` instead of `idle` on that
side and the overspend guard blocks the batch, which is the honest answer. Two details that matter:
the tolerance is the buffer rather than an epsilon, because a slice can only hit its target to within
one base unit of the token — a microdollar for a 6-decimal stable, which is rounding, not a shortfall;
and the swap is counted **net of the pool fee**, because on a 1% pool the gross figure clears the check
by more than `minLiquidity`'s whole tolerance.

### Result on the reported manager

Optimize fills the same four pools for the same $0.91, the batch clears the guard (`over: []`), and
every leg's `amount*Desired` is covered by its slice plus its pre-swap output — so it settles rather
than reverting. Draw: ETH 98.8% of idle, USDC 98.9%, WBTC 91.0%. The WBTC 0.3% leg is 37 base units
where it used to be 382 122 091.

`src/lib/planner/volatileOptimizeFeasible.test.ts` pins this end to end on the live fixture.

## Out of scope

`weightsFor` ranks pools by raw `getLiquidity`, but `L` is not comparable across different pairs — in
this manager the ETH pools took 99.9998% of the weight only because ETH/USDC `L` is numerically ~10⁶
larger than WBTC/USDC `L`, not because they are deeper. Weighting belongs on the USD value of active
liquidity. Separate task.
