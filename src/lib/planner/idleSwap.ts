import type { Address } from "viem";
import type { ManagerPool } from "@/lib/types";
import { poolIdOf, swapPriceLimit } from "./allocate";
import { poolFeeBps } from "./constants";
import { haircutOther, otherToStable, WITHDRAW_SLIPPAGE_BPS, type WithdrawToParams } from "./withdraw";

/**
 * Convert idle balance from one managed currency into another, without the money leaving the manager.
 *
 * This needs no new contract code, which is not obvious and is the whole point of the module.
 * `BaseLPManager.withdrawTo` takes a list of pulls AND a list of swaps, and nothing requires the
 * first list to be non-empty:
 *
 *   - the pull loop iterates `pulls.length` (zero iterations on an empty array);
 *   - each swap runs in a CONFIGURED pool (`pools[_indexOf(poolId)]`), so both of its currencies are
 *     necessarily managed — the input cannot be some stray token;
 *   - `_settleManaged` then settles the swap's negative delta by transferring the input currency out
 *     of the manager's own balance, i.e. out of idle;
 *   - the aggregate guard `currencyDelta(requestedCurrency) >= amount` sees only the swap's output,
 *     so `amount` acts as a **minAmountOut**: under-delivery reverts, surplus dusts back to idle;
 *   - `_take(requestedCurrency, recipient, amount)` with `recipient == manager` returns it to idle.
 *
 * Two consequences worth stating out loud rather than discovering later. The protocol fee is NOT
 * charged: `_skimFees` runs only inside `_pullLiquidity`, and there is no pull here. And this path is
 * `onlyOwnerNFT` — an operator (or the MCP agent) cannot call it at all, so this is a feature for the
 * owner's hands, not for automation.
 */

/** Exact-input, because here the INPUT is a balance the user typed and the manager already holds. */
export type IdleSwapPlan = {
  params: WithdrawToParams;
  /** The pool the swap routes through, for the preview. */
  poolId: `0x${string}`;
  /**
   * Spot value of the input — the basis the floor is cut from, NOT a forecast: the pool's own fee is
   * not in it. It does not go to the UI (task_112): shown as "Expected" it overstated every swap by
   * the fee, 1–30 bps depending on the pool, while `minOut` right under it had the fee taken out.
   */
  expectedOut: bigint;
  /** What the pool can actually deliver at the live price: spot minus the pool's own fee. */
  netExpectedOut: bigint;
  /** The floor written into `amount`: under this, the transaction reverts and nothing moves. */
  minOut: bigint;
  /** Pool fee in bps, derived from the key rather than assumed. */
  feeBps: number;
};

/**
 * Pick the route: a configured pool holding exactly this pair.
 *
 * Deepest first. In v4 the same pair can be configured twice at different fee tiers or tick spacings,
 * and the shallow one is the one that moves under a swap of any size. `liquidity` comes from the same
 * lens read as the pool list, so this costs nothing.
 */
export function routeForPair(
  pools: readonly ManagerPool[],
  from: Address,
  to: Address,
): ManagerPool | undefined {
  const a = from.toLowerCase();
  const b = to.toLowerCase();
  const matches = pools.filter((p) => {
    const c0 = p.key.currency0.toLowerCase();
    const c1 = p.key.currency1.toLowerCase();
    return (c0 === a && c1 === b) || (c0 === b && c1 === a);
  });
  return matches.sort((x, y) => ((y.liquidity ?? 0n) > (x.liquidity ?? 0n) ? 1 : -1))[0];
}

export function planIdleSwap(args: {
  pools: readonly ManagerPool[];
  from: Address;
  to: Address;
  amountIn: bigint;
  /** Idle balance of `from`, so the plan can refuse before the chain does. */
  idleFrom: bigint;
  manager: Address;
  slippageBps?: number;
}): { plan?: IdleSwapPlan; error?: string } {
  const { pools, from, to, amountIn, idleFrom, manager } = args;
  const slip = args.slippageBps ?? WITHDRAW_SLIPPAGE_BPS;

  if (from.toLowerCase() === to.toLowerCase()) return { error: "Pick two different currencies." };
  if (amountIn <= 0n) return { error: "Enter an amount." };
  if (amountIn > idleFrom) return { error: "Amount exceeds the idle balance." };

  const pool = routeForPair(pools, from, to);
  // No route is a real answer here, not a failure: the manager can only swap inside the pools it was
  // configured with, and that set is frozen at creation. Saying so is more useful than a revert.
  if (!pool) return { error: "No configured pool trades this pair." };

  const sqrtP = pool.sqrtPriceX96 ?? 0n;
  if (sqrtP <= 0n) return { error: "No live price for that pool — try again in a moment." };

  const zeroForOne = pool.key.currency0.toLowerCase() === from.toLowerCase();
  const toIsCurrency0 = !zeroForOne;
  const expectedOut = otherToStable(amountIn, sqrtP, toIsCurrency0);

  // The pool's OWN fee, plus the price-limit slippage. A flat fee assumption under-shoots the floor on
  // a 1% pool, and the swap reverts on every attempt. A dynamic-fee key carries a flag, not a fee:
  // read as one it is 83 886 bps and the floor goes negative, so say what is wrong instead.
  const feeBps = poolFeeBps(pool.key.fee);
  if (feeBps === undefined) return { error: "That pool's fee is dynamic, so a safe minimum output cannot be set here." };
  // Fee and slippage are subtracted from the SPOT figure once, together — never from a number that
  // already has the fee out of it, or the fee is charged twice in the floor.
  const netExpectedOut = haircutOther(expectedOut, Math.ceil(feeBps));
  const minOut = haircutOther(expectedOut, Math.ceil(slip + feeBps));
  if (minOut <= 0n) return { error: "Amount is too small to swap." };

  return {
    plan: {
      params: {
        recipient: manager,
        requestedCurrency: to,
        amount: minOut,
        pulls: [],
        // Exact INPUT: negative amountSpecified. The opposite choice from planWithdrawPositions, and
        // for the opposite reason — there the input (freed liquidity) was the uncertain side, here it
        // is a balance already sitting in the manager and the OUTPUT is what drifts.
        swaps: [
          {
            poolId: poolIdOf(pool.key),
            zeroForOne,
            amountSpecified: -amountIn,
            sqrtPriceLimitX96: swapPriceLimit(sqrtP, zeroForOne, slip),
          },
        ],
      },
      poolId: poolIdOf(pool.key),
      expectedOut,
      netExpectedOut,
      minOut,
      feeBps,
    },
  };
}
