// One slippage figure, three scales. The same "50" a user types into Advanced means three different
// things by the time it reaches the contract, and until this module the conversion lived only in
// comments next to each use (the audit's M2):
//
// * `swapPriceLimit` scales √P by it, so the swap may move the PRICE by about twice as much;
// * `shiftSqrtPrice` / `minLiquidityForPriceBand` read it as a move of PRICE, which is what the user
//   means (task_133);
// * `minAmountOut` takes it off the swap's OUTPUT.
//
// Keeping the helpers side by side is the point: a caller that needs one of these conversions finds the
// others next to it instead of re-deriving a literal `2 *`.

// Rounding room under the floor: the contract's L and ours round down independently, a wei apart.
const ROUNDING_BPS = 1n;
const SQRT_SCALE = 1_000_000_000n;

// The deepest a band may reach down: a price −100 % away is zero and √(negative) is NaN, which
// `BigInt` throws on — inside a render's useMemo, so one "15000" typed into Advanced took the whole
// manager route down (task_154). Past it the band already reaches a hundredth of the price; the
// floor there is as good as zero, which is what the user asked for.
const MAX_DOWN_BPS = 9_999;

/** √P for a price moved by `bps` (signed): √(P·(1 + bps/1e4)) = √P · √(1 + bps/1e4). */
export function shiftSqrtPrice(sqrtPriceX96: bigint, bps: number): bigint {
  const b = Number.isFinite(bps) ? Math.max(bps, -MAX_DOWN_BPS) : 0;
  const factor = BigInt(Math.round(Math.sqrt(1 + b / 10_000) * Number(SQRT_SCALE)));
  return (sqrtPriceX96 * factor) / SQRT_SCALE;
}

// sqrtPriceLimitX96 guard for a pre-swap leg, derived from the live price ± `sqrtBps`. Selling token0
// (zeroForOne) pushes price down, so the limit is a lower bound; buying token0 pushes it up, so the
// limit is an upper bound. Matches the AllocLeg.swapPriceLimit field the manager passes straight into
// the v4 swap. The bps apply to √P, not to the price — see `marginalPriceMoveBps`.
export function swapPriceLimit(sqrtPriceX96: bigint, zeroForOne: boolean, sqrtBps: number): bigint {
  const bps = BigInt(Math.round(sqrtBps)); // a fractional figure must not throw in render (task_161)
  return zeroForOne ? (sqrtPriceX96 * (10_000n - bps)) / 10_000n : (sqrtPriceX96 * (10_000n + bps)) / 10_000n;
}

/**
 * How far the PRICE may move before a swap hits `swapPriceLimit(…, sqrtBps)`: (1 ± s)² ≈ 1 ± 2s, so
 * twice the figure. What a pre-swap budget has to be expressed in when it is sized against that limit.
 */
export function marginalPriceMoveBps(sqrtBps: number): number {
  return 2 * sqrtBps;
}

/**
 * The `minLiquidity` floor that tolerates the price moving by `slippageBps` — of PRICE, not of L.
 *
 * The contract compares the L it mints with this floor, and L is levered on price: at ±10 % a 1 bps
 * move of price costs ~10 bps of L, at ±1 % ~100 (task_133). A floor of "L × (1 − 50 bps)" therefore
 * tolerated ~5 bps of price on a ±10 % range and half a bp on ±1 % — one unrelated trade between quote
 * and inclusion — while the swap limit on the same leg, set from the same number, allowed more than 50
 * (it is applied to √P).
 *
 * So the floor is the liquidity the leg still mints at the edges of the tolerated band around each of
 * `prices`. `min(L0, L1)` peaks where the two sides balance and falls toward either edge, so its minimum
 * over the band is at one of the edges — evaluating them is exact, no leverage approximation needed.
 * `estAt` is whatever "the L this leg mints if the price is here" means for the caller: fixed amounts
 * for an allocate, amounts that themselves depend on the price for a recenter.
 */
export function minLiquidityForPriceBand(
  estAt: (sqrtPriceX96: bigint) => bigint,
  prices: readonly bigint[],
  slippageBps: number,
): bigint {
  let floor: bigint | undefined;
  for (const sq of prices) {
    for (const bps of [0, -slippageBps, slippageBps]) {
      const l = estAt(bps === 0 ? sq : shiftSqrtPrice(sq, bps));
      if (floor === undefined || l < floor) floor = l;
    }
  }
  return ((floor ?? 0n) * (10_000n - ROUNDING_BPS)) / 10_000n;
}
