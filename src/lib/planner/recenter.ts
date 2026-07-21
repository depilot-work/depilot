import type { Hex } from "viem";
import type { PositionView } from "@/lib/types";
import { getSqrtRatioAtTick, getLiquidityForAmounts, swapPriceLimit } from "./allocate";
import { estimateSwapOut } from "./volatileAllocate";

// VolatileLPManager.recenter param builder: move an open position to a new range (remove → optional
// rebalancing swap → re-add under the same salt). The re-add is sized from the FREED amounts (the
// position's current principal), like reinvest; `minLiquidity` floors it at (1 − slippage).

export type RecenterParams = {
  salt: Hex;
  newTickLower: number;
  newTickUpper: number;
  zeroForOne: boolean;
  swapAmountIn: bigint;
  swapPriceLimit: bigint;
  minAmountOut: bigint;
  minLiquidity: bigint;
};

export type RecenterInput = Pick<PositionView, "salt" | "key" | "amount0" | "amount1" | "sqrtPriceX96">;

export function planRecenter(
  position: RecenterInput,
  newTickLower: number,
  newTickUpper: number,
  opts: { slippageBps?: number; preSwap?: { zeroForOne: boolean; swapAmountIn: bigint; minAmountOut?: bigint } } = {},
): RecenterParams {
  const slip = opts.slippageBps ?? 50;
  const sqrtA = getSqrtRatioAtTick(newTickLower);
  const sqrtB = getSqrtRatioAtTick(newTickUpper);
  // Freed principal re-projected onto the new range at the live price → the L we can re-add. Floor at
  // (1 − slippage). (A rebalancing swap shifts the freed ratio; the floor stays conservative, and the
  // manager sizes the real add from the actual freed deltas — minLiquidity is only the guard.)
  const est = getLiquidityForAmounts(position.sqrtPriceX96, sqrtA, sqrtB, position.amount0, position.amount1);
  const minLiquidity = (est * (10_000n - BigInt(slip))) / 10_000n;

  let zeroForOne = false;
  let swapAmountIn = 0n;
  let priceLimit = 0n;
  let minAmountOut = 0n;
  if (opts.preSwap && opts.preSwap.swapAmountIn > 0n) {
    zeroForOne = opts.preSwap.zeroForOne;
    swapAmountIn = opts.preSwap.swapAmountIn;
    priceLimit = swapPriceLimit(position.sqrtPriceX96, zeroForOne, slip);
    const out = estimateSwapOut(position.sqrtPriceX96, zeroForOne, swapAmountIn, position.key.fee);
    minAmountOut = opts.preSwap.minAmountOut ?? (out * (10_000n - BigInt(slip))) / 10_000n;
  }

  return {
    salt: position.salt,
    newTickLower,
    newTickUpper,
    zeroForOne,
    swapAmountIn,
    swapPriceLimit: priceLimit,
    minAmountOut,
    minLiquidity,
  };
}
