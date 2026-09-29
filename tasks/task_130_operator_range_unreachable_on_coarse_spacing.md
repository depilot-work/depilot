# task_130 — an operator cannot build a range in pools with coarse tick spacing, two thirds of the time

## Why

Reported while testing `moveLiquidity` through the operator MCP against
`https://unisafe.envelop.is/manager/42161/0xcd302d069307312ef0a48ee2de6c41cd9754477b`.

`propose_move` into the manager's WBTC/USDC 0.3 % pool (`0x70bf44c3…`, `tickSpacing = 60`) was
rejected by the planner, with the ticks it had chosen itself:

```
The range 66360…68400 has its midpoint 27.0 bps from the oracle reference (tick 67353); an
operator's range may sit at most 10 bps from it. The pool's tick spacing is 60, so the midpoint
can only land on a multiple of it — no range this operator can build is inside the bound while
the reference sits where it does. The owner is not measured against it.
```

The diagnosis in that message is wrong, and it is wrong in the direction that costs the operator
access to the pool. A valid range existed; the builder just cannot express it.

## Symptom

An operator (the MCP server, or the agent driving it) cannot `allocate`, `recenter` or accept a
`move` into any pool whose `tickSpacing` is coarse relative to `maxMidOffsetBps`, unless the oracle
reference happens to sit near a multiple of the spacing. The owner is unaffected — `rangeFor` only
applies the reference centring when the caller is not the owner
(`mcp/write.ts`, `byOwner` in `proposeRecenter` / `proposeMove`).

On this manager that is 5 of 13 configured pools at `tickSpacing = 60`, plus one at `200`.

## Cause

`defaultRecenterRange` (`src/lib/planner/recenter.ts:36`) builds the range symmetrically:

```ts
const width = Math.max(tickSpacing, tickUpper - tickLower);
const half = Math.max(tickSpacing, snap(width / 2, tickSpacing));
const center = snap(referenceTick ?? curTick, tickSpacing);
return { lower: center - half, upper: center + half };
```

`half` is snapped to the spacing, so the range always spans an **even** number of spacings, and its
midpoint always lands on a multiple of the spacing. With `spacing = 60` the reachable midpoints are
60 ticks apart, so the worst case is 30 ticks ≈ 30 bps from the reference — three times the
`maxMidOffsetBps = 10` bound the contract enforces (`task_054`).

But the bounds only have to be multiples of the spacing; their **midpoint** does not. A range
spanning an **odd** number of spacings has its midpoint on an odd multiple of `spacing / 2`. The
reachable midpoints are therefore 30 ticks apart, not 60, and the worst case is 15 ticks.

Worked through on the case above — reference `67353`, spacing `60`:

| range | spacings | midpoint | offset | verdict |
|---|---|---|---|---|
| `[66360, 68400)` (what the builder chose) | 34, even | 67380 | 27 bps | rejected |
| `[66300, 68340)` (the other even candidate) | 34, even | 67320 | 33 bps | rejected |
| `[66360, 68340)` | 33, **odd** | **67350** | **3 bps** | accepted |

The two even candidates are the only ones the builder can reach: its midpoints are 60 ticks apart,
and `67353` falls between them. `67350` is unreachable with an even count and 3 ticks from the
reference.

The third row is not hypothetical: passing those ticks explicitly to `propose_move` produced a plan
that simulated and executed — tx
[`0xd94cc313…d1fcfa`](https://arbiscan.io/tx/0xd94cc313205c3b325dd1f3d7a1bf8a83d5755a65370348f591858b6223d1fcfa),
block 509080735.

## How often it bites

With the even-only builder, the midpoint is inside the bound only when the reference lies within
`maxMidOffsetBps` of a multiple of the spacing: 21 ticks out of every 60, **35 % of the time**.
Allowing odd spacing counts halves the gap between reachable midpoints, and the reference is then
covered 21 times out of every 30 — **70 %**, with the remaining misses at most 15 ticks.

At `tickSpacing = 200` (the WBTC/USDC 1 % pool, `0x108a840f…`) the even-only builder covers 21 of
200, about **10 %** of the time.

## What to do

In `defaultRecenterRange`, choose the midpoint as the nearest multiple of `tickSpacing / 2` to the
reference rather than of `tickSpacing`, and derive the bounds from it:

* midpoint on a multiple of the spacing → symmetric half-width, as today (even count);
* midpoint on an odd multiple of half the spacing → half-width of `spacing/2 + n·spacing` (odd count).

Keep the requested width as the target and pick the `n` closest to it; the width then differs from
the requested one by at most one spacing, which is already true today.

Two things to preserve while changing it:

* the owner path must keep centring on the **pool** tick, not the reference — that is the price they
  actually trade at, and it is deliberate (`recenter.ts:30`);
* the returned bounds must stay multiples of `tickSpacing`, or `PoolManager` rejects them outright.

`snap` currently rounds to the nearest multiple; the odd case needs its own helper rather than a
change to `snap`, which `planMove`/`planRecenter` also use for other purposes.

## Where it is used

`defaultRecenterRange` feeds `rangeFor` in `mcp/write.ts`, which serves `propose_recenter` and
`propose_move`. The UI reaches the same builder through `useRecenter` / `useMove`, but the owner path
there is not gated, which is why this has never shown up on screen.

> **Поправка (task_142, аудит 2026-09-tx R5).** Раньше здесь было написано, что `rangeFor` обслуживает
> и дефолтный диапазон volatile `propose_allocate`. Это было неверно: allocate брал `rangeAroundTick`
> вокруг тика пула и в `defaultRecenterRange` не заходил, как и `VolatilePoolTile` в dApp. С task_142
> оба allocate-пути для оператора идут через этот же построитель (ширина 200 spacing'ов).

## Not in scope

The error message is worth rewording once the builder is fixed — it currently asserts that no range
exists, which will be false. Leave the *measurement* alone: the 10 bps bound itself is
`maxMidOffsetBps` on the contract and is not what is wrong here.
