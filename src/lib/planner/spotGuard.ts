// How large a pre-swap may be before it trips the guard that follows it.
//
// An operator's operation swaps first and adds after, and the add is checked against the oracle using
// the pool's price *after* that swap. The spot tolerance (50 bps by default) is tighter than the swap
// tolerance (100), so an operation can execute its own swap perfectly and then be rejected for the price
// its swap produced. Measured on the audit's fixtures, a pre-swap worth more than ~25-30 bps of the
// pool's active liquidity is enough to do it.
//
// The maths is the v4 identity for a swap inside one tick: for token1 in, √P moves by amountIn / L; for
// token0 in, 1/√P does. Inverting either gives the input that moves the price by a target fraction.

import { marginalPriceMoveBps } from "./priceBand";

const Q96 = 2n ** 96n;

/** Basis points as a fraction, e.g. 50 -> 0.005. */
const frac = (bps: number) => bps / 10_000;

/**
 * Largest input amount that keeps the post-swap price within `toleranceBps` of where it is now, scaled
 * down by `use` (half the tolerance by default — the guard compares against the oracle reference, not
 * against the pre-swap price, so the pool may already be part of the way there before we start).
 *
 * Returns undefined when there is nothing to bound it with: no liquidity read, or a pool at price zero.
 * The caller then leaves the swap alone rather than inventing a limit.
 */
export function maxPreSwapIn(args: {
  liquidity: bigint | undefined;
  sqrtPriceX96: bigint;
  zeroForOne: boolean;
  toleranceBps: number;
  use?: number;
}): bigint | undefined {
  const { liquidity, sqrtPriceX96, zeroForOne, toleranceBps } = args;
  const use = args.use ?? 0.5;
  if (!liquidity || liquidity <= 0n || sqrtPriceX96 <= 0n || toleranceBps <= 0) return undefined;

  const delta = frac(toleranceBps) * use;
  if (!(delta > 0) || delta >= 1) return undefined;

  const sqrtP = Number(sqrtPriceX96) / Number(Q96);
  const L = Number(liquidity);

  // token1 in pushes the price up: amountIn = L * (√P' - √P), √P' = √P * √(1 + delta)
  // token0 in pushes it down:      amountIn = L * (1/√P' - 1/√P), √P' = √P * √(1 - delta)
  const amount = zeroForOne
    ? (L / sqrtP) * (1 / Math.sqrt(1 - delta) - 1)
    : L * sqrtP * (Math.sqrt(1 + delta) - 1);

  if (!Number.isFinite(amount) || amount <= 0) return undefined;
  return BigInt(Math.floor(amount));
}

/**
 * Clamp a planned pre-swap to what the spot guard will tolerate.
 *
 * Returns the amount to use and whether it was cut. A cut one is not a failure to report as an error:
 * the operation still works, it just rebalances less than it wanted, and the operator repeats it — one
 * operator call per transaction is the rule now, so splitting is the only way anyway.
 */
export function clampPreSwap(
  swapAmountIn: bigint,
  limit: bigint | undefined,
): { swapAmountIn: bigint; clamped: boolean } {
  if (limit === undefined || swapAmountIn <= limit) return { swapAmountIn, clamped: false };
  return { swapAmountIn: limit, clamped: true };
}

/**
 * The two bounds on a balancing pre-swap, in one place (the audit's R4). Recenter, move and the volatile
 * allocate row each used to assemble them by hand, and each assembled a different subset: the Recenter
 * modal passed no price limit at all, the allocate row bounded only an operator, MCP never passed the
 * spot bound — and every path missing one reverted for it in a thin pool.
 *
 * `priceLimitBps` — the leg's own `swapPriceLimit`, which scales √P by the slippage figure and so lets the
 * price move about twice that. Past it the swap partially fills and the manager answers SwapSlippage.
 * Applies to everyone, so it is required. `use` 0.9 keeps a margin for the liquidity the swap crosses
 * into, which the single-tick identity does not model.
 *
 * `spotToleranceBps` — the oracle spot guard, which runs on the price this very swap produces and is
 * tighter than the swap's own tolerance. Operators only; the owner is not gated, so the caller passes
 * undefined for them.
 *
 * Undefined when neither bound can be expressed (no liquidity read): the swap is then left alone, the
 * leg's `swapPriceLimit` and `minAmountOut` still stand, and the simulation is the last word.
 */
export function preSwapLimit(guard: {
  liquidity: bigint | undefined;
  sqrtPriceX96: bigint;
  zeroForOne: boolean;
  priceLimitBps: number;
  spotToleranceBps?: number;
}): bigint | undefined {
  const bound = (toleranceBps: number, use?: number) =>
    maxPreSwapIn({ liquidity: guard.liquidity, sqrtPriceX96: guard.sqrtPriceX96, zeroForOne: guard.zeroForOne, toleranceBps, use });
  const limits = [bound(guard.spotToleranceBps ?? 0), bound(marginalPriceMoveBps(guard.priceLimitBps), 0.9)].filter(
    (l): l is bigint => l !== undefined,
  );
  return limits.length ? limits.reduce((a, b) => (a < b ? a : b)) : undefined;
}
