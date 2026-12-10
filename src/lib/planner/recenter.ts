import type { Hex } from "viem";
import type { PositionView } from "@/lib/types";
import { getAmountsForLiquidity, getLiquidityForAmounts, getSqrtRatioAtTick, rangeShare0, sqrtPriceAfterSwap } from "./allocate";
import { minLiquidityForPriceBand } from "./priceBand";
import { clampPreSwap, preSwapLimit } from "./spotGuard";
import { guardPreSwap, type PreSwapRequest } from "./volatileAllocate";
import { DEFAULT_SLIPPAGE_BPS } from "./constants";

// VolatileLPManager.recenter param builder: move an open position to a new range (remove → optional
// rebalancing swap → re-add under the same salt). The re-add is sized from the FREED amounts (the
// position's current principal), like reinvest; `minLiquidity` floors it at what that re-add still mints
// if the price moves by the slippage figure (see planRecenter).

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

// The old range and its liquidity are part of the input because what a recenter frees depends on where
// the price is when it runs: the floor re-projects the position at each price it tolerates instead of
// taking today's amounts as fixed (the audit's R2).
export type RecenterInput = Pick<
  PositionView,
  "salt" | "key" | "amount0" | "amount1" | "sqrtPriceX96" | "tickLower" | "tickUpper" | "liquidity"
>;

/**
 * The range of exactly `n` spacings whose midpoint sits closest to `target`.
 *
 * Both bounds are multiples of the spacing, so the midpoint is a multiple of HALF of it: an even `n`
 * lands it on a multiple of the spacing, an odd `n` on the half-offset between two of them. That is
 * the whole lever this module has for hitting a target midpoint more finely than the grid — see
 * `defaultRecenterRange`.
 *
 * Worked in doubled ticks throughout, so an odd spacing (which puts the midpoint on a half-integer)
 * stays exact instead of picking up a float. The returned bounds are always integers: for even `n`
 * the halving is exact, and for odd `n` the doubled span is odd*spacing, which cancels the half.
 */
function rangeOfSpacings(
  n: number,
  target: number,
  spacing: number,
): { lower: number; upper: number; offset: number } {
  const span = n * spacing;
  const period = 2 * spacing;
  const mid2 = Math.round((2 * target - span) / period) * period + span;
  const lower = (mid2 - span) / 2;
  return { lower, upper: lower + span, offset: Math.abs(mid2 / 2 - target) };
}

// Default new range for a recenter: centred on the price, keeping the position's current width
// (rounded to a whole number of spacings). This re-centers a drifted position without changing how
// wide it is.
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
  const spacings = width / tickSpacing;
  // The width the caller asked for, in spacings, rounded to an even count — the only count a
  // symmetric half-width can produce, and what this builder has always returned.
  const even = Math.max(2, 2 * Math.round(spacings / 2));

  // The owner is measured against nothing, so keep the requested width exactly and centre on the pool
  // tick. The half-grid below buys precision the owner has no use for, and pays a spacing of width for
  // it.
  if (referenceTick === undefined) {
    const { lower, upper } = rangeOfSpacings(even, curTick, tickSpacing);
    return { lower, upper };
  }

  // An operator's midpoint has to land within `maxMidOffsetBps` of the reference. With even counts
  // alone the reachable midpoints sit a full spacing apart, so the reference can fall half a spacing
  // from the nearest one — 30 ticks at spacing 60, three times the 10 bps bound — and every range this
  // builder can produce is refused, though a legal one exists. An odd count offsets the grid by half a
  // spacing and halves that worst case; it costs one spacing of width, which is the cheaper of the two
  // (task_130).
  const odd = Math.max(1, 2 * Math.round((spacings - 1) / 2) + 1);
  const evenRange = rangeOfSpacings(even, referenceTick, tickSpacing);
  const oddRange = rangeOfSpacings(odd, referenceTick, tickSpacing);
  // Ties keep the even count: same distance to the reference, and it is the width already asked for.
  const { lower, upper } = oddRange.offset < evenRange.offset ? oddRange : evenRange;
  return { lower, upper };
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
  // Absent liquidity, nothing is capped. `priceLimitBps` is required, and so is the guard: a caller that
  // left it out got an uncapped swap in a thin pool and a mined SwapSlippage (the audit's R4 — the
  // Recenter modal did exactly that), and the compiler is the cheapest place to catch the next one.
  //
  // `spotReferenceTick` — the reference that spot bound is measured from. With it the budget counts
  // where the pool already sits against it (the audit's R9); without it, the blind half-tolerance.
  guard: { poolLiquidity?: bigint; spotToleranceBps?: number; spotReferenceTick?: number; priceLimitBps: number },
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
    const limit = preSwapLimit({
      liquidity: guard.poolLiquidity,
      sqrtPriceX96: freed.sqrtPriceX96,
      zeroForOne,
      priceLimitBps: guard.priceLimitBps,
      spotToleranceBps: guard.spotToleranceBps,
      spotReferenceTick: guard.spotReferenceTick,
    });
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
  opts: {
    slippageBps?: number;
    preSwap?: PreSwapRequest;
    // The pool's active liquidity, to aim the floor at the price the pre-swap leaves. Without it the
    // floor assumes the swap may take the price all the way to its own limit.
    poolLiquidity?: bigint;
  } = {},
): RecenterParams {
  const slip = opts.slippageBps ?? DEFAULT_SLIPPAGE_BPS;
  const spot = position.sqrtPriceX96;
  const { zeroForOne, swapAmountIn, swapPriceLimit: priceLimit, minAmountOut } = guardPreSwap({
    sqrtPriceX96: spot,
    feePips: position.key.fee,
    slippageBps: slip,
    preSwap: opts.preSwap,
  });

  // The floor models what the contract does (VolatileLPManager._handleRecenter): pull the whole position
  // at the price of the moment, run the swap, re-add the freed deltas at the new range at the price the
  // swap left. It used to be "today's amounts at today's price × (1 − slippage)", which failed both ways:
  //
  // * L is levered on price, and on a recenter doubly so — the freed amounts move with the price too —
  //   so without a swap one or two ticks of drift reverted MinLiquidityNotMet ([-200,200] → [-400,400]
  //   at ±2 ticks);
  // * with a swap, the estimate came from the unbalanced amounts BEFORE it, and a one-sided position
  //   has min(L0, 0) = 0 there — no floor at all.
  //
  // Now: freed amounts re-projected at the removal price, minus the swap input, plus the least the swap
  // may return (`minAmountOut`, which the contract enforces), re-added at the removal price and at where
  // the swap is aimed from there. `minLiquidityForPriceBand` walks the removal price across the band.
  const oldA = getSqrtRatioAtTick(position.tickLower);
  const oldB = getSqrtRatioAtTick(position.tickUpper);
  const newA = getSqrtRatioAtTick(newTickLower);
  const newB = getSqrtRatioAtTick(newTickUpper);
  // Where the swap takes the price, as a ratio of √P that holds wherever it starts in the band: the
  // single-tick estimate when the pool's liquidity is known, else the swap's own limit (past it the
  // manager reverts SwapSlippage anyway, so no successful recenter adds further out).
  const aim =
    swapAmountIn === 0n
      ? spot
      : opts.poolLiquidity && opts.poolLiquidity > 0n
        ? sqrtPriceAfterSwap(spot, opts.poolLiquidity, zeroForOne, (swapAmountIn * BigInt(1_000_000 - position.key.fee)) / 1_000_000n)
        : priceLimit;
  const addAt = (sqRemove: bigint) => (sqRemove * aim) / spot;
  const floor0 = (x: bigint) => (x > 0n ? x : 0n);
  const estAt = (sq: bigint) => {
    const freed = getAmountsForLiquidity(sq, oldA, oldB, position.liquidity);
    const a0 = floor0(freed.amount0 + (zeroForOne ? -swapAmountIn : minAmountOut));
    const a1 = floor0(freed.amount1 + (zeroForOne ? minAmountOut : -swapAmountIn));
    const here = getLiquidityForAmounts(sq, newA, newB, a0, a1);
    if (aim === spot) return here;
    // The add lands somewhere between the removal price and the aim; the L of fixed amounts peaks
    // inside an interval and falls toward its ends, so the ends bound it.
    const there = getLiquidityForAmounts(addAt(sq), newA, newB, a0, a1);
    return here < there ? here : there;
  };
  // A band that reaches past the old range's edge can hold a price where the position frees only one
  // token and the re-add mints nothing, so the honest floor over it is 0 — and a 0 floor is no price
  // guard on the add at all, less than the old "× (1 − slippage)" gave. Narrow the tolerance until the
  // floor is real instead: such a recenter then reverts on a move it could not have survived anyway,
  // rather than adding at whatever price it meets.
  let bps = slip;
  let minLiquidity = spot > 0n ? minLiquidityForPriceBand(estAt, [spot], bps) : 0n;
  while (spot > 0n && minLiquidity === 0n && bps > 0) {
    bps = Math.floor(bps / 2);
    minLiquidity = minLiquidityForPriceBand(estAt, [spot], bps);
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

/**
 * The share of a recenter's freed value that the new range can take back, after the balancing swap
 * (task_289). 1 when the swap balances it; far less when the swap was cut — an operator's swap is
 * bounded by the oracle's spot deviation, and in a pool already trading off the reference it can be
 * cut to nothing. What the range cannot take stays in the manager's idle balance. Approximate (the
 * swap is valued at the current price less the pool fee, impact ignored): it decides whether a
 * DISCRETIONARY recenter is worth sending, not an amount.
 */
export function redeployShare(
  freed: { amount0: bigint; amount1: bigint; sqrtPriceX96: bigint },
  swap: { zeroForOne: boolean; swapAmountIn: bigint } | undefined,
  feePips: number,
  newLower: number,
  newUpper: number,
): number | undefined {
  const sp = Number(freed.sqrtPriceX96) / 2 ** 96;
  if (!(sp > 0)) return undefined;
  const price = sp * sp; // token1 raw per token0 raw
  const keep = 1 - feePips / 1e6;
  let a0 = Number(freed.amount0);
  let a1 = Number(freed.amount1);
  if (swap && swap.swapAmountIn > 0n) {
    const x = Number(swap.swapAmountIn);
    if (swap.zeroForOne) {
      a0 -= x;
      a1 += x * price * keep;
    } else {
      a1 -= x;
      a0 += (x / price) * keep;
    }
  }
  const value = a0 * price + a1;
  if (!(value > 0)) return undefined;
  const r0 = rangeShare0(freed.sqrtPriceX96, getSqrtRatioAtTick(newLower), getSqrtRatioAtTick(newUpper));
  const deployable = r0 >= 1 ? a0 * price : r0 <= 0 ? a1 : Math.min((a0 * price) / r0, a1 / (1 - r0));
  return Math.max(0, Math.min(1, deployable / value));
}
