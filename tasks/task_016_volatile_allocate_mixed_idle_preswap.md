# task_016 — Volatile Allocate: pre-swap for mixed idle (MAX "exceeds idle" fix)

Bug (reported on manager `0x6072…264b`, Arbitrum): topping up an ETH/USDC position and clicking **MAX**
errored with "Planned amounts exceed idle for ETH", despite idle being ~all USDC.

## Root cause
`buildVolatileAllocRow` only fired the balancing pre-swap when idle was **fully** single-sided
(`idle_short < need` on one side AND `idle_surplus ≥ 2×need` on the other). The manager actually held a
little **native ETH dust** (0.000105 ETH, rounds to "0" in the UI) alongside 0.4937 USDC. At MAX the
half/half split makes each side's need exceed its own idle, but USDC idle was `< 2×need`, so **neither**
swap branch fired → it LP'd both sides → drew more ETH than available → over-spend error.

## Fix
Generalize the pre-swap to rebalance a **mixed** idle: value each side in USD, and when one side is
below the target half while the other has a surplus, swap the surplus side's excess to cover the deficit
(capped by the surplus) — not only the fully-single-sided case. Update `used0`/`used1` accounting:
the surplus side pays its LP + the swap input; the deficit side contributes all its idle.

Verified with an exhaustive sweep (every ETH:USDC split, both token orderings, totals 0.49→1000, price
wobble) — no over at MAX — plus regression tests in `volatileAllocate.test.ts`.

Files: `src/lib/planner/volatileAllocate.ts`, `src/lib/planner/volatileAllocate.test.ts`.
