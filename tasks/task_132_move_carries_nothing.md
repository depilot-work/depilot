# task_132 — a move whose destination trades none of what the position holds is sent and reverts `ZeroLiquidity`

## Why

Reported by the owner of `https://unisafe.envelop.is/manager/42161/0xa3d8edf658409b0cf43b5ab5d95d5f749489bb04`:
a move from the UI failed on chain.

Transaction: [`0xad8b9570…19ed`](https://arbiscan.io/tx/0xad8b9570a715683861e43df9ef5967aad6e522a12a514f4c6179de9c64ce19ed)
(Arbitrum, block 509744013, 2026-09-28 15:14 UTC), sent by the owner `0x23802e…68d6`. Gas burnt, no
funds moved.

## Symptom

`moveLiquidity` reverted with `0x10074548` = `ZeroLiquidity()` (replayed with `eth_call` at N−1; Tenderly
shows the revert inside the manager's `unlockCallback`, with no data). Decoded call:

```
moveLiquidity(
  fromSalt  = 0x0b5b4083…bba4,          // ARB/USDC 0.3 %, range [-291360, -291240)
  liquidity = 243316456479355,          // the whole position
  add = { poolId: WBTC/USDC 0.05 % (0x80c735c5…), tickLower: 67160, tickUpper: 67280,
          amount0Desired: 0, amount1Desired: 0, swapAmountIn: 0, minLiquidity: 0 })
```

## Cause

The source position is two spacings wide and the price had left it downwards (pool tick ≈ −292300
against a range starting at −291360), so at the time of the move it held **3.0866 ARB and 0 USDC**
(lens `managerFull` at block N−1).

The destination WBTC/USDC shares only USDC with ARB/USDC. `planMove` (`src/lib/planner/move.ts`)
carries freed principal across by address (`freedForDestination`), so the 3.09 ARB went to `idle0`
and the add was left with `0 / 0`. Nothing in the planner refuses that: `sharesCurrency` checks that
the pools share a currency, not that the position currently holds any of it. The contract sizes L from
the declared amounts (`VolatileLPManager._addLiquidityAt`), gets 0, and reverts `ZeroLiquidity` — the
whole unlock with it.

The modal saw it and said so — "Carrying 0% of the position" plus the idle warning — and still left
**Move liquidity** enabled. And `useMove` writes without simulating, so the wallet was the only thing
between the click and a mined revert.

Two smaller holes on the same path:

* when `planMove` throws, `MoveModal` swallows the reason (`catch { return undefined }`), so the button
  goes grey with no explanation although the comment next to it promises "the reason below";
* `moveDestinations` offers pools that can only ever produce this revert while the position sits out of
  range on the side of a currency they do not trade.

## What to do

1. **Planner.** `planMove` refuses a move whose add would mint zero liquidity — nothing carried into
   the destination, or carried only on a side the chosen range cannot use — with a typed error that
   says which it is. MCP `propose_move` gets the same refusal instead of a `simulation_reverted`.
2. **Destinations.** `moveDestinations` takes the position's current amounts and drops pools into
   which it would carry nothing. When that empties the list, the modal says why (the position is
   entirely in X, which no other pool of this manager trades) and points at recenter.
3. **Modal.** Show the planner's refusal as a notice; the button stays disabled.
4. **Hook.** `useMove` simulates `moveLiquidity` from the connected account before asking the wallet
   to sign, and surfaces a revert through the same `error` the modal already renders.

## How to verify

* `move.test.ts`: a source that holds only the currency the destination does not trade → refused;
  `moveDestinations` excludes that destination; a source holding the shared currency still plans.
* `MoveModal.test.tsx`: the out-of-range case shows the reason and no enabled button.
* On prod after deploy: open the manager above, **Move** on the ARB/USDC position — WBTC/USDC is not
  offered; ETH/ARB (if configured) is.
