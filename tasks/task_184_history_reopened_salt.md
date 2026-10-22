# task_184 — position history: a reopened salt is one record, and every recenter reads as "≥"

## Symptom
Two defects in what the manager page and the position card compute from the indexed history.

1. **A reopened salt merges with its earlier openings.** When liquidity reaches zero the contract
   deletes the position (`_pullLiquidity`), and the same salt can be opened again: on Stable every
   "withdraw everything → allocate again" into the same pool does it (salt = poolId); on Volatile an
   `allocate` with the old salt. The index keeps one record per salt:
   - The Graph path (`insight/sources/graphHistory.ts`, `assemble`): one `open` at the **first**
     opening, `lifetimeFees` summed over all openings, no close event.
   - The Envelop index (`apiservice`, `LP_HISTORY_POSITIONS_SQL`): one row per salt, `opened_block` =
     the first opening, `entry` = the sum of every opening's allocate/move legs.

   The lens gives the live position's own `openedAt` (the current opening). So:
   - **Earned (USD):** correct. Each fee is counted once.
   - **% a year:** inflated. Fees of earlier openings were divided by the age of the current one,
     over an `entry` that holds every opening's deposits.
   - **IL and the card's charts:** computed from that same mixed `entry` and timeline.
2. **False "≥" on Earned.** `isSilent` treated every `recenter`/`reinvest` without amounts as "fees
   realised but not reported". Since contracts v2.1.0 (uniswap-smart-wallet task_047) both emit
   `FeesCollected` with amounts in the same transaction, and the index returns it as a separate
   `fees` event next to them. So every v2.1+ manager that had ever recentered showed "≥" while its
   figure was complete.

## Evidence
- Manager `0xcd302d…477b` (Arbitrum, Volatile v2.1.0, all positions closed on 2026-10-22, NFT sent to
  `0x…dEaD`). `/api/managers/42161/0xcd30…/history` (source `oracle`): salts `0xe54c…` and
  `0x873c…` each have `fees` and `recenter` at the same second (2026-09-21 08:41:56,
  2026-10-15 07:08:19). On master `silentOps` = 2 and Earned prints "≥ $0.30"; the figure is complete.
- Contracts: `git show v2.0.0:src/BaseLPManager.sol` has no `emit FeesCollected` on the realise path;
  v2.1.0 does (`_skimFees`, emitted only when fees are non-zero).
- v4 itself (`Position.update`): reopening a key with zero liquidity owes no old fees — `feesOwed`
  uses the old liquidity, 0. So nothing carries over on-chain; only our history merges.

## Cause
- History is keyed by salt everywhere, and nothing marks where one opening ends.
- The silent-op rule looked at the event alone, not at the `fees` event that accompanies it.

## What was done
- `src/lib/data/historyLives.ts` — `splitLives(history, openedAt)`: everything before the live
  position's `openedAt` is an earlier opening. The contract sets `openedAt` only when opening from
  zero (top-up, recenter and move into a live salt keep it), so this boundary is exact.
  - The current opening gets its own events (plus its own `open` marker), the fee sum of its own
    `fees` events, and **no `entry`**. The index's `entry` covers all openings, and "unknown" is
    more honest than a wrong IL and APR.
  - Earlier openings get the remainder of the index's total, so the two always add up to it.
  - Events without `time` are not split. The Envelop index has no `chain_time` on 130/8453, so
    there it behaves as before.
- `yieldPositions`: a live position carries only its current opening; earlier openings are added as
  a closed position (fees count, no %).
- `usePositionHistory`: the card gets the current opening only. The browser scan needs no cut: it
  starts at `openedAt`.
- `realisedYield`: `recenter`/`reinvest` is silent only when no `fees` event shares its transaction
  (by `tx`, else by block time).

## Left open
- **Entry per opening from the Envelop index.** That needs `apiservice` to return openings
  separately. To be agreed with the index; until then, a reopened position on 42161/8453 shows no
  IL and no %.
- A v2.1+ recenter with zero accrued fees emits nothing and still counts as silent ("≥"). This is
  rare and errs on the safe side.
- Hosted MCP `insight/get_position_history` returns the merged record. The skill describes
  `lifetimeFees` as "earned since opening"; for a reopened salt that means since the first opening.

## Tests
- `src/lib/data/historyLives.test.ts` — the split, the remainder, the dropped `entry`, no split
  without time or without `openedAt`, an event in the reopening second.
- `src/lib/data/realisedYield.test.ts` — a paired `fees` (same tx / same time) removes "≥"; a `fees`
  in another tx does not; a reopened salt keeps the dollar total, loses the inflated % (was ~1,660 %),
  keeps "since" at the first opening.
- Checked on the live history of `0xcd30…`: `silentOps` 2 → 0, `lowerBound` false.
