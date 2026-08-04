# task_052 — Allocate opened a near-duplicate again, this time by the rule

## Why

Reported after task_049 shipped: an allocate on
[0x6072…264b](https://unisafe.envelop.is/manager/42161/0x60723973abf3bbc2ce7eb4400b728390d55e264b)
opened three new positions instead of topping up. Checked against the chain, and most of it was
correct — but one case was a near-duplicate that the fix declined to prevent **on purpose**.

At the block before the allocate (491022527) the manager held three positions; the rest had been
closed by the withdraw that preceded it. What the allocate then did:

| pool | already there | result |
|---|---|---|
| ETH/USDC 0.05% | `0xec7f913d` | **topped up**, L 1 133 674 121 832 → 1 175 697 964 451 — task_049 working, this is the recentered-salt case |
| WBTC/USDC 0.05% | *nothing* | opened `0x897e6039` — correct, the pool was empty |
| WBTC/USDC 0.3% | *nothing* | opened `0xce627237`, back under its original range-derived salt — correct |
| ETH/USDC 0.3% | `0x465f393b` −205440…−196380 | opened `0x827c1fc5` −206940…−194940 ← **the duplicate** |

The last one is `SAME_BAND` doing its job. Live tick was −200954, so the seeded band was
−206940…−194940 (±6000), and the existing position is ±4530:

```
IoU = 9060 / 12000 = 0.755   against a threshold of 0.90
```

That threshold exists to protect a genuinely different width from being swallowed, and 25% narrower
*is* a different width — the same numbers are the fixture in task_049's
"does not adopt across a real change of width". The code did what it says.

The problem is that the rule is right for Advanced and wrong for Lite. **Lite has no range control at
all** — the slider is Advanced-only, so `range` stays empty and the band is always whatever
`rangeAroundTick` seeds. A second band in one pool therefore cannot be something a Lite user asked
for: there is no way to ask for it. They pressed "allocate", and got a position beside the one they
already had.

## What was done

**B — Lite consolidates.** `positionOnRange` takes `consolidate` (set when `!advanced`) plus the live
`tick`: the best-overlapping position that **contains the current price** wins, whatever the overlap.
Containing the price is the qualifier that matters — a top-up of an out-of-range position cannot be
two-sided, so a fresh centred band is the right answer there, and without a live tick it declines to
consolidate rather than guess. Advanced keeps the exact/`SAME_BAND` rule: there the width is a choice.

**C — Advanced says it out loud.** When the open-new row is about to open beside a position that is
live on this price, the tile names that position's range and offers one click — "Top up that one
instead" — which pins the range to its ticks. That makes it an exact match, so the existing adoption
path takes it from there; no new state, no second way to do the same thing.

Replayed against the exact state that produced the duplicate:

| pool | Lite (new) | Advanced |
|---|---|---|
| ETH/USDC 0.05% | top up `0xec7f913d` | top up `0xec7f913d` |
| ETH/USDC 0.3% | **top up `0x465f393b`** | open new (+ the notice) |
| WBTC/USDC 0.05% | open new — pool empty | open new |
| WBTC/USDC 0.3% | **top up `0x8cd1b9d4`** | open new (+ the notice) |

## Worth knowing before this ships

B is stronger than the one case that prompted it. WBTC/USDC 0.3% above consolidates into a band
overlapping the seed by **0.18** (±1080 against ±6000) — a position that got its shape from a
`recenter`, not from any Lite action. That follows from the rule as agreed: in Lite, a pool that
already holds a live position never gets a second one. If that turns out to be too blunt, the knob is
a floor on the overlap in consolidate mode — but a floor is exactly what produced this report, so it
should come back only with a case behind it.

## Not in scope

The duplicate that now exists on Arbitrum — `0x465f393b` and `0x827c1fc5` overlap 75% in one pool.
Merging two positions is not an operator action (`recenter` keeps its own salt), so it needs a
withdraw and a re-allocate: the owner's call.
