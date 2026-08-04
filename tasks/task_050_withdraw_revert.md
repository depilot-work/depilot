# task_050 — A withdraw reverted, and the UI called it a success

## Why

Reported against [manager 0x6072…264b](https://unisafe.envelop.is/manager/42161/0x60723973abf3bbc2ce7eb4400b728390d55e264b):
[`0xf0ef9890…`](https://arbiscan.io/tx/0xf0ef989019201626f7beec6491a2fed919b21267c8a164bb2a1c6839bdbfab3f)
reverted, the Withdraw button never came back, and a second attempt
([`0xd9cad5bb…`](https://arbiscan.io/tx/0xd9cad5bb9d5d14d0db31a41cb4eccac6b15c8b4d0a7f8e26a56543f35a5415b2))
went through. Two independent defects, and the UI one is worse than it looked.

## A. Why it reverted

`AmountNotDelivered(248087105480259, 249573089578698)` — `withdrawTo` had to deliver an exact figure
and came up **59.5 bps short** (`BaseLPManager.sol:459`).

Not price movement: the 0.3% pool's tick was −201010 at blocks 490990600, 490990651 and 490991957
alike. It is a stale snapshot. The plan pins **three** numbers into calldata — the exact `amount` to
deliver, and one **exact-input** swap size per position — from a single lens read. Between that read
and mining, both positions rotated value out of ETH and into USDC:

| pool | sold by the plan | actually freed | left unsold |
|---|---|---|---|
| ETH/USDC 0.3% | 160 049 USDC | 161 196 | 1 147 = 614 998 609 013 wei |
| ETH/USDC 0.05% | 75 669 USDC | 76 909 | 1 240 = 664 394 453 826 wei |

Those 2 387 base units — **51 bps of the request** — were never sold and settled to idle as dust,
while `amount` still demanded the ETH figure computed when the positions held more ETH. The delta
check counts only the requested currency, so unsold USDC cannot help it.

There was no margin to absorb it. Both positions were drained in full (`liquidityToPull == L`), so
there is no over-pull room by construction, and the only buffer is `WITHDRAW_HAIRCUT_BPS` = 25 + 15 =
40 bps applied to the swapped side alone — worth ~20 bps of the total, 499 146 179 157 wei.

Reconstructed against the execution block: `122 053 975 256 596` (ETH freed) + `126 080 976 472 821`
(what the stale exact-input swaps return) = `248 134 951 729 417`, within 0.02% of the on-chain
`248 087 105 480 259` (the rest is price impact and the protocol-fee skim).

The retry succeeded because the UI had re-read the positions: it sold 161 196 / 76 883 — the current
amounts — and asked for slightly less.

## B. A reverted transaction read as a confirmation

`useTxStatus` set `isConfirmed = receipt.isSuccess`. But `isSuccess` means a receipt **arrived**:
viem's `waitForTransactionReceipt` resolves for a reverted transaction exactly as for a successful one
and never reads `receipt.status`. So the revert propagated as a confirmation —
`useOnConfirmed` fired, `useWithdrawFlow.advance()` reached the end of the sequence, toasted
**"Withdrawal complete"**, and the page replaced the form with `<WithdrawResult>` built from the
Transfer logs of a transaction that emitted none. That empty panel is the "button didn't come back".

No error was shown anywhere because `flow.error` is the **write** error, and the write succeeded. The
flow's abort effect watched only that error, so nothing retracted the step machine either.

`useTxStatus` is the shared plumbing under thirteen hooks — allocate, recenter, claim, reinvest,
setOperator and the rest all reported success on a revert.

## What was done

**B (first commit).** `isConfirmed` now means mined **and** succeeded; a new `reverted` flag carries
the other case. `useWithdrawFlow` aborts its step machine on `reverted` as it already did on a write
error, and exposes `reverted` + the hash so the page can say what happened and link the transaction.
Everything else built on `useTxStatus` is fixed by the change itself: a revert simply stops
confirming.

**A (second commit).** Two changes that only work as a pair — which took a failing test to see:

1. *Swap for what is missing, not for what the snapshot held.* The other-side leg becomes **exact
   output** of the requested currency the position still owes (the form the manager's own comment
   prefers), so whatever it actually frees is what gets spent and any surplus dusts. That removes the
   51 bps term outright.
2. *Ask for less than the model's maximum.* `WITHDRAW_DRIFT_BPS` (150) discounts the deliverable
   estimate behind Available/MAX and the pull sizing — the **whole** position value, not just the
   swapped side, because the requested side shrinks too when the pool moves.

The first attempt applied (2) alone and the drift test failed, which is the useful part. Under a full
drain there is no over-pull room, so a smaller `take` shrinks the exact-output buy one-for-one and the
delivered total tracks straight down with it: `delivered − take = freedS_actual − freedS_planned`,
margin or no margin. Tolerance has to come from **over-buying**: the leg is sized against a requested
side assumed already drifted down by the margin, giving

```
delivered − take = freedS · (driftBps − d)
```

so the plan survives a rotation `d` up to `driftBps` and no further. Dampening is what makes that
overbuy affordable — for a full drain the buy works out to `(1 − drift) · otherInS`, comfortably
inside the freed other side. Both directions are pinned by tests, including the 1.4% rotation from the
incident and the boundary beyond it.

The over-buy is not a cost: it is delivered into the manager's own settle, so what the pool doesn't
take back comes home as dust. The withdraw preview's "Dust → manager" now includes it.

## From review

Seven follow-ups, six of them real.

**The carry of an adopted Top-up amount was render-only** (task_049's mitigation, tightened here).
Displaying `amounts[matched.salt]` on the adopting row without writing it under the row's own key
built a leg the idle split had never heard of — no slice, so it sized against the whole residual — and
left the original entry live under the old key, ready to return as a second leg the moment the price
drifted off the overlap threshold. It is a state write now: move the figure, clear the old key.

**Three hooks never went through `useTxStatus`** and were still on `receipt.isSuccess`:
`useCreateManagerBase`, `useDeposit`, `useOperators`. The first is the same class and worse — a
reverted `create` still returned `createdAddress`, so the app navigated to a manager that was never
deployed. The commit message's "every one of the thirteen hooks" was wrong: twelve route through it.

**A revert mid-sequence claimed nothing had moved.** A mixed withdrawal is `[idle, positions]`; when
the idle transfer lands and `withdrawTo` then reverts, funds *have* gone to the recipient. The flow now
keeps the hashes that succeeded and the notice names them.

**`planCloseAll` was outside the fix entirely** — no haircut, no margin, no swaps, full drain, so
"Withdraw all" reverts on exactly the composition move that killed the sized withdraw. It carries the
drift margin now, and the sweep that follows it dampens the freed side it was computed from (an ERC-20
transfer for more than the manager ends up holding just reverts, and that step runs after the close
has already succeeded).

**The swap's price limit did not cover the margin.** It is set off the plan-time price and the adverse
drift pushes straight at it, so v4 could revert on a crossed limit before any of the 150 bps was
spent. The limit is `slip + drift` now — the margin is unusable otherwise.

**The MCP positions read failed open.** One transient RPC error silently restored both behaviours
task_049 removed. It raises `positions_unavailable` instead, and the proposal summary carries each
leg's `salt` and a `topUp` flag so an agent can see when "open here" became "top up 0xabc…".

**Rejected:** nothing. The one weak finding — that the Advanced slider showed the seed while the row
targeted the adopted ticks — was real too; the slider renders the row's actual range now.
