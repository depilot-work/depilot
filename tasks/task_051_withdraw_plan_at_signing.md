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

## What this does not need

A contract change. `withdrawTo`'s exactness is the right shape for an owner-only drain — the caller
naming what it wants and the contract refusing to deliver less is exactly the guarantee that caught
the original bug. The defect is that the caller is guessing when it does not have to.

## Related

- `tasks/task_050_withdraw_revert.md` — the incident, the exact-output legs, and the margins this
  would let us shrink.
- `src/lib/planner/withdraw.ts` — `planWithdrawPositions`, `planCloseAll`, `valueInRequested`.
- `src/hooks/useWithdrawFlow.ts` — where the sequence is fired, and where the fresh read would go.
