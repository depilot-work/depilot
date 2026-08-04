# task_051 — Build the withdraw plan at signing time, not at render time

## Why

task_050 fixed a real withdraw revert and then took three rounds of review to stop leaking new holes
out of the fix. Every one of those holes had the same shape, and it is worth naming it rather than
patching it a fourth time.

`withdrawTo` takes an **exact** `amount` the contract must deliver, plus per-position swap legs, and
checks `got < amount ⇒ AmountNotDelivered` (`BaseLPManager.sol:456`). All three numbers are computed
off-chain from one `UniLens.positions` read and then frozen into calldata. Between that read and the
block, the pools move and the positions re-mix — and a full drain has no over-pull room to absorb it,
because `liquidityToPull` caps at `L`.

So the plan is a prediction, and everything task_050 added is a margin against being wrong:

| guard | covers | added in |
|---|---|---|
| `WITHDRAW_HAIRCUT_BPS` (40) | the swap's own loss: fee + slippage limit | before |
| `WITHDRAW_DRIFT_BPS` (150) | the requested side shrinking between read and block | task_050 |
| swap capped at the freed other side | the *other* side shrinking — the opposite move | task_050 review 2 |
| `dampenForDrift` on `planCloseAll` | the same, for "Withdraw all", which has no swaps at all | task_050 review 1 |

They interact. The margin is in **composition** units while the risk arrives as a **price** move, and
the conversion between them is the position's own band width — so the same 150 bps is generous on a
stable pair and thin on a ±20% volatile band. It costs the user 1.5% of every Available/MAX figure
permanently, and "Withdraw all" now leaves that 1.5% behind as idle. All of that is the price of
predicting state that is knowable exactly, moments later, for free.

The user's own second attempt is the evidence: identical shape, same positions, same full drain — it
succeeded because the UI had re-read the positions in between.

## What to do

Read the positions and pool prices **at the moment of signing** and build `WithdrawToParams` from that
read, instead of from whatever the page last rendered. The plan then leaves for the wallet a block or
two old rather than however long the form has been open, and the margins can come down to what a
couple of blocks of movement actually justifies.

Shape (to be settled in the task, not here):

- `execute()` / `executeAll()` await a fresh `usePortfolio`/lens read (`refetch`), rebuild the plan from
  its result, and only then call `writeContract`. The page keeps rendering its estimate for preview;
  the estimate stops being what gets signed.
- The preview and the signed plan can then legitimately differ. Decide whether a material difference
  (say the deliverable dropping below what the user typed) should re-prompt rather than silently sign
  something smaller.
- Revisit `WITHDRAW_DRIFT_BPS` afterwards with a measurement, not a guess: sample `positions` a few
  blocks apart on the live Arbitrum manager across the pools it holds, and size the margin off the
  observed composition drift per block. It is very likely well under 150 bps once the window is
  seconds instead of minutes.
- With the margin smaller, re-examine whether `planCloseAll` can sweep its own remainder after all —
  the reason it cannot today is that the held-back amount is large enough to matter.

## What was done

`WithdrawSeqStep` carries a **planner**, not a plan. `useWithdrawFlow.fireStep` awaits it and only then
signs, so each transaction is built from a read taken when that step fires. In a mixed sequence that
matters twice over: the positions step used to be planned before the idle transaction had even been
sent, and it now plans after that transaction has confirmed. A planner may refuse — `planError` aborts
the sequence and says why, instead of signing something the fresh read no longer supports.

`useManagerInfo.refetch()` is awaitable and returns the freshly read view (the lens path answers in one
call); `viewFromConfig` / `idleOf` are the mapping, lifted out of the hook's memo so a read can be used
outside render.

**"Withdraw all" no longer strands its margin.** The sweep is the second transaction, so its planner
runs after the close has landed — the freed sides are already idle by then and it simply takes every
non-zero balance. It no longer has to guess `current + freed − delivered` from a read taken before the
close was sent, which is the only reason task_050 had to dampen it. `planCloseAll` keeps its margin
(it is still the first transaction, still exact, still no over-pull room); what it holds back now comes
out in the sweep behind it.

## The margin was measured, and stays at 150 bps

The task guessed the margin could come down "well under 150 bps" once the window is seconds. The
measurement says otherwise. Sampling `UniLens.positions` on the live Arbitrum manager across eight
consecutive ~240-block windows (≈60 s each, the realistic wallet-confirm-plus-inclusion window):

| position | worst move of the requested side in one window |
|---|---|
| `0xec7f913d` ETH/USDC 0.05% | **131.7 bps** |
| `0x8cd1b9d4` WBTC/USDC 0.3% | 94.5 bps |
| `0x465f393b` ETH/USDC 0.3% | 26.8 bps |
| `0x66b90d67`, `0xce627237` (dust, tens of base units) | 155–270 bps, almost all integer granularity |

So a single minute already eats most of 150 bps on a real volatile position. Planning at signing removes
the *unbounded* staleness — a form open for an hour — but not the signing window itself, and the margin
is sized for that window, not for the form. **Do not lower it on intuition.** Re-measure on a stable
manager before considering a per-product value.

## What this does not need

A contract change. `withdrawTo`'s exactness is the right shape for an owner-only drain — the caller
naming what it wants and the contract refusing to deliver less is exactly the guarantee that caught
the original bug. The defect is that the caller is guessing when it does not have to.

## Related

- `tasks/task_050_withdraw_revert.md` — the incident, the exact-output legs, and the margins this
  would let us shrink.
- `src/lib/planner/withdraw.ts` — `planWithdrawPositions`, `planCloseAll`, `valueInRequested`.
- `src/hooks/useWithdrawFlow.ts` — where the sequence is fired, and where the fresh read would go.
