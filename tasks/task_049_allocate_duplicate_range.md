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

## Not in scope

The duplicate that already exists on Arbitrum. Merging two positions on the same range is not an
operator action — `recenter` cannot move liquidity under a different salt — so it needs a withdraw and
a re-allocate, which is the owner's call.
