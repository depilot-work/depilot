# task_049 — Allocate opens a second position on a range that already has one

## Why

Found on [manager 0x6072…264b](https://unisafe.envelop.is/manager/42161/0x60723973abf3bbc2ce7eb4400b728390d55e264b)
right after the task_048 batch went through. The ETH/USDC 0.05% pool now holds **two positions at the
identical range** `-202060 … -200060`:

| salt | liquidity | opened |
|---|---|---|
| `0xec7f913d…` | 1133674121832 | 22 Jul, recentered into this range 25 Jul |
| `0x8c23a63a…` | 34578595022 | by the allocate above |

Economically that is one position split in two, and it costs from here on: every later `recenter`,
`claimFees` and `reinvest` walks the salt list, so the extra entry is gas on every operation forever;
lifetime fees and `get_position_history` split across two records; and the descriptor's `~APR`
annualises each one from its own `openedAt`.

### The mechanism

Nothing decided to open rather than top up — nothing decides that at all. `VolatilePoolTile` renders
one **Open-new** row per pool with `salt` left undefined, so the planner derives it from the range:

```
salt = keccak256(abi.encode(poolId, tickLower, tickUpper))   // saltForRange
```

and `VolatileLPManager._addLiquidityV` merges into an existing position whenever `_positions[salt]`
is already live. Same pool + same range ⇒ same salt ⇒ top-up, automatically. That is the whole rule.

It failed here because **`recenter` keeps the position's original salt** while repointing its range
(`VolatileLPManager.sol:308` — "same salt + pool, keep openedAt"). After a recenter a position's salt
no longer equals `saltForRange(its current range)`, so it becomes unreachable by the range-derived
path. Verified with the app's own function:

```
saltForRange(0x864abca0…, -202060, -200060) = 0x8c23a63a…   ← the position that was just opened
the position already sitting on that range  = 0xec7f913d…
```

Any allocate into a band a recentered position already occupies duplicates it. Optimize makes that
routine: it seeds the open-new range from the live tick (`rangeAroundTick`, centre ± 100·tickSpacing),
and a position recentered onto the live price sits exactly there.

## What to do

`rangeMatchesPosition(pos, poolId, tickLower, tickUpper)` already exists in `volatileAllocate.ts` —
it compares pool + range and ignores the salt, which is precisely the missing comparison — and has no
callers. Wire it in: when the open-new row's effective range matches an open position in that pool,
the row targets **that position's salt** and becomes a top-up, and the separate Top-up row for it is
not rendered (two rows on one salt would collide in the batch, which `dupSalts` blocks).

Keeping the row keyed `${poolId}:new` matters — Optimize fills that key, so its money still lands in
the pool instead of falling into a hole.

Rows can now be unmounted by that switch, so `VolatileAllocRow` must retract its leg on unmount;
without it a hidden row leaves a phantom entry in the batch forever (latent before this task: rows
already unmount when a position closes or a pool leaves the config).

## From review

Three more holes in the same rule, all found reviewing the first commit.

**The mirror case reverts the whole batch.** Adopting covers "a position sits on my range under a
foreign salt". The opposite — "nothing sits on my range, but the salt my range derives is live at a
*different* range" — is the same recenter, seen from the other side, and `_addLiquidityV` answers it
with `RangeMismatch`, killing every leg in the transaction including other pools'. `freeSaltForRange`
re-derives until the salt is unclaimed: the operator asked to open at this range, and a stale hash
collision is no reason to refuse.

**Exact-tick matching does not survive the price moving.** `rangeAroundTick` centres on
`round(tick / tickSpacing) * tickSpacing`, so a fraction of a percent of price movement slides the
seeded band by a whole spacing and equality stops matching — a twin overlapping the original by 99%,
which is the outcome this task exists to prevent. `positionOnRange` now takes the best position
overlapping by ≥ 0.9 (intersection over union). A range the operator *typed* in Advanced is still
honoured to the tick (`exact`), because that is a request, not a seed. Adopting takes the position's
ticks as well as its salt — a top-up may not move the range.

**The MCP operator path had the same bug**, and this manager is operator-driven, so
`propose_allocate` is where it was most likely to recur. `Writer.buildLeg` now reads the manager's
positions once per batch and applies the same adopt-or-free-salt rule to any leg whose salt the agent
left off.

Also carried over: an amount typed into a Top-up row that the open-new row then adopts is displayed by
the adopting row rather than orphaned under a key nothing reads.

Checked and rejected: the review also reported master's typecheck as red, on the grounds that
`budgetOf`'s fallback lost `max0`/`max1`. `tsc` types `a ?? b` as the non-nullable left operand and
never checks `b` here — verified by restoring the old line and running `npm run typecheck` clean, and
corroborated by pipeline #217 passing. The fallback was still worth completing (it would have produced
`NaN` if it were ever reachable, which it is not: every rendered row has a budget entry).

## Not in scope

The duplicate that already exists on Arbitrum. Merging two positions on the same range is not an
operator action — `recenter` cannot move liquidity under a different salt — so it needs a withdraw and
a re-allocate, which is the owner's call.
