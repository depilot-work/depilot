import type { Hex } from "viem";
import type { PositionView } from "@/lib/types";
import { getSqrtRatioAtTick, getLiquidityForAmounts, swapPriceLimit } from "./allocate";
import { clampPreSwap, maxPreSwapIn } from "./spotGuard";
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

// Snap a tick to the pool's spacing.
const snap = (tick: number, spacing: number) => Math.round(tick / spacing) * spacing;

// Default new range for a recenter: symmetric around the price, keeping the position's current width
// (snapped to spacing). This re-centers a drifted position without changing how wide it is.
//
// `referenceTick` is what an OPERATOR must centre on. Since task_054 the manager compares the midpoint
// of an operator's range against the oracle reference and rejects anything further than
// `maxMidOffsetBps` — so centring on the current pool tick produces a range the contract refuses exactly
// when the pool has drifted from the feeds, which is the moment a recenter is wanted. An owner is not
// gated and keeps the pool tick, which is the price they will actually trade at.
export function defaultRecenterRange(
  curTick: number,
  tickLower: number,
  tickUpper: number,
  tickSpacing: number,
  referenceTick?: number,
): { lower: number; upper: number } {
  const width = Math.max(tickSpacing, tickUpper - tickLower);
  const half = Math.max(tickSpacing, snap(width / 2, tickSpacing));
  const center = snap(referenceTick ?? curTick, tickSpacing);
  return { lower: center - half, upper: center + half };
}

// Balancing pre-swap for a recenter: after the old position is removed the manager holds its freed
// principal (amount0, amount1); the NEW range at the live price wants a different token ratio, so we
// swap the surplus side into the short one. Value is compared in token1 terms via the POOL price (no
// external USD feed needed). Returns undefined when no meaningful swap is needed (already balanced, or
// float dust). Amounts use JS numbers — approximate by design; the contract floors the result with
// minAmountOut/minLiquidity.
export function recenterPreSwap(
  freed: { amount0: bigint; amount1: bigint; sqrtPriceX96: bigint },
  newLower: number,
  newUpper: number,
  // Two bounds, both needing the pool's active liquidity to be expressed as an input amount:
  //
  // `spotToleranceBps` — the oracle spot guard, which runs on the price this very swap produces and is
  // tighter than the swap's own tolerance, so an operation can execute its swap perfectly and then be
  // rejected for the price it made (the audit's R-7). Operators only; the owner is not gated.
  //
  // `priceLimitBps` — the leg's own `swapPriceLimit`, which scales √P by the slippage figure and so
  // allows the price to move about twice that. Past it the swap partially fills and the manager answers
  // SwapSlippage, which is what a rebalancing swap does in a thin pool. Applies to everyone.
  //
  // Absent liquidity, or absent both tolerances, nothing is capped.
  guard?: { poolLiquidity?: bigint; spotToleranceBps?: number; priceLimitBps?: number },
): { zeroForOne: boolean; swapAmountIn: bigint; clamped: boolean } | undefined {
  const sp = Number(freed.sqrtPriceX96) / 2 ** 96; // sqrt(price)
  if (!(sp > 0)) return undefined;
  const price = sp * sp; // token1 per token0 (raw)
  const sqrtA = 1.0001 ** (newLower / 2);
  const sqrtB = 1.0001 ** (newUpper / 2);
  const spc = Math.min(Math.max(sp, sqrtA), sqrtB); // clamp into the range for the ratio
  // Per-unit-liquidity token shapes for [A,B] at the (clamped) price — the geometric ratio the add wants.
  const shape0 = sqrtB > spc ? (sqrtB - spc) / (spc * sqrtB) : 0;
  const shape1 = spc > sqrtA ? spc - sqrtA : 0;
  const sv0 = shape0 * price;
  const svTotal = sv0 + shape1;
  if (svTotal <= 0) return undefined;
  const r0 = sv0 / svTotal; // fraction of the position's value that should sit in token0

  const a0 = Number(freed.amount0);
  const a1 = Number(freed.amount1);
  const value = a1 + a0 * price; // total freed value, in token1 terms
  const need0 = (value * r0) / price; // token0 raw the new range wants
  const need1 = value * (1 - r0);

  const capped = (zeroForOne: boolean, amount: number) => {
    const bound = (toleranceBps: number, use?: number) =>
      maxPreSwapIn({ liquidity: guard?.poolLiquidity, sqrtPriceX96: freed.sqrtPriceX96, zeroForOne, toleranceBps, use });
    const spot = bound(guard?.spotToleranceBps ?? 0);
    // √P moves by the slippage figure, so the price may move by twice it; `use` keeps a margin for the
    // liquidity the swap crosses into, which the single-tick identity does not model.
    const priceLimit = bound(2 * (guard?.priceLimitBps ?? 0), 0.9);
    const limits = [spot, priceLimit].filter((l): l is bigint => l !== undefined);
    const limit = limits.length ? limits.reduce((a, b) => (a < b ? a : b)) : undefined;
    return { zeroForOne, ...clampPreSwap(BigInt(Math.floor(amount)), limit) };
  };

  // Swap the surplus side; ignore sub-0.5% dust (avoids a pointless micro-swap + its fee).
  if (a0 - need0 > 0 && a0 - need0 > a0 * 0.005) return capped(true, a0 - need0);
  if (a1 - need1 > 0 && a1 - need1 > a1 * 0.005) return capped(false, a1 - need1);
  return undefined;
}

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
