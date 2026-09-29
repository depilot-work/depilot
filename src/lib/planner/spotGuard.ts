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
import { spotOffsetBps, sqrtPriceTick } from "@/lib/oracleReference";

const Q96 = 2n ** 96n;

/** Basis points as a fraction, e.g. 50 -> 0.005. */
const frac = (bps: number) => bps / 10_000;

/** Kept off the spot bound when the pool's distance to it is known: the reference moves between the
 *  plan and the block, and the contract floors the deviation, so "exactly on the bound" is not a target. */
export const SPOT_MARGIN_BPS = 2;

/**
 * Largest input amount that keeps the post-swap price within `toleranceBps`.
 *
 * Without `offsetBps` the budget is measured from where the pool is now and scaled down by `use` (half
 * the tolerance by default): the guard compares against the oracle reference, not against the pre-swap
 * price, and without knowing where the pool sits against it the only safe thing is to assume it may
 * already be part of the way there.
 *
 * With `offsetBps` — the pool's signed distance from the reference, `spotOffsetBps` — the budget is
 * DIRECTIONAL (the audit's R9): the distance from here to the edge the swap is heading for, less
 * `marginBps`, times `use` (0.9 by default, the same allowance for crossed liquidity the price-limit
 * bound keeps). A pool already 30 bps down a 45 bps bound leaves a down-swap ~13 bps, not the 22.5 the
 * blind half gave, which is what reverted SpotPriceOutOfBounds after a correctly-clamped swap; a swap
 * heading back toward the reference gets the whole way across to the far edge. A pool already at or
 * past the edge in the swap's direction leaves 0: any swap that way only makes the add's revert surer.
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
  offsetBps?: number;
  marginBps?: number;
}): bigint | undefined {
  const { liquidity, sqrtPriceX96, zeroForOne, toleranceBps, offsetBps } = args;
  if (!liquidity || liquidity <= 0n || sqrtPriceX96 <= 0n || toleranceBps <= 0) return undefined;

  let delta: number;
  if (offsetBps === undefined || !Number.isFinite(offsetBps)) {
    delta = frac(toleranceBps) * (args.use ?? 0.5);
  } else {
    // The pool sits at ref·(1+o); the edge the swap heads for is ref·(1∓t). The move from here to there,
    // as a fraction of the current price: down to 1−t, or up to 1+t.
    const t = frac(Math.max(0, toleranceBps - (args.marginBps ?? SPOT_MARGIN_BPS)));
    const here = 1 + frac(offsetBps);
    const room = zeroForOne ? 1 - (1 - t) / here : (1 + t) / here - 1;
    if (!(room > 0)) return 0n;
    delta = room * (args.use ?? 0.9);
  }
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
  /**
   * The oracle reference (a fractional tick is fine) the spot bound is measured from. With it the spot
   * budget counts where the pool already sits (the audit's R9); without it, the blind half-tolerance.
   */
  spotReferenceTick?: number;
}): bigint | undefined {
  const { liquidity, sqrtPriceX96, zeroForOne } = guard;
  const poolTick = guard.spotReferenceTick !== undefined ? sqrtPriceTick(sqrtPriceX96) : undefined;
  const offsetBps =
    poolTick !== undefined && guard.spotReferenceTick !== undefined ? spotOffsetBps(poolTick, guard.spotReferenceTick) : undefined;
  const spot = maxPreSwapIn({ liquidity, sqrtPriceX96, zeroForOne, toleranceBps: guard.spotToleranceBps ?? 0, offsetBps });
  const price = maxPreSwapIn({ liquidity, sqrtPriceX96, zeroForOne, toleranceBps: marginalPriceMoveBps(guard.priceLimitBps), use: 0.9 });
  const limits = [spot, price].filter((l): l is bigint => l !== undefined);
  return limits.length ? limits.reduce((a, b) => (a < b ? a : b)) : undefined;
}

/**
 * How far below fair value an operator's swap is expected to execute, in bps: the pool fee, the price
 * impact, and where the pool sits against the reference, signed — a pool that already pays the seller
 * more than fair eats into the rest (the audit's U6).
 *
 * The oracle's swap check compares the realized output with the reference-priced one and refuses past
 * `maxDeviationBps` (100 bps on the deployments) — fee INCLUDED, which on a 1% pool leaves nothing. It
 * is a warning to show, not a reason to shrink the swap: the owner is not gated, and a smaller swap
 * still pays the whole fee.
 *
 * The impact is the single-tick average price √P·√P' (exact inside one tick) when the pool's liquidity
 * is known; otherwise the swap's own worst case, `slippageBps` of √P. Undefined for a dynamic-fee pool
 * (the fee is not in the key) or a pool without a price.
 */
export function oracleSwapShortfallBps(a: {
  feePips: number;
  sqrtPriceX96: bigint;
  referenceTick: number;
  zeroForOne: boolean;
  swapAmountIn: bigint;
  liquidity?: bigint;
  slippageBps: number;
}): number | undefined {
  if (a.feePips & DYNAMIC_FEE_FLAG) return undefined;
  const sp = Number(a.sqrtPriceX96) / Number(Q96);
  const poolTick = sqrtPriceTick(a.sqrtPriceX96);
  if (!(sp > 0) || poolTick === undefined || a.swapAmountIn <= 0n) return undefined;
  const r = 1.0001 ** (poolTick - a.referenceTick); // pool price over reference price
  const amt = Number(a.swapAmountIn);
  const L = a.liquidity && a.liquidity > 0n ? Number(a.liquidity) : undefined;
  // √P'/√P after the swap: token1 in lifts √P by amt/L, token0 in lifts 1/√P by amt/L.
  const s =
    L !== undefined
      ? a.zeroForOne
        ? 1 / (1 + (amt * sp) / L)
        : 1 + amt / (L * sp)
      : a.zeroForOne
        ? 1 - frac(a.slippageBps)
        : 1 + frac(a.slippageBps);
  const keep = 1 - a.feePips / 1_000_000;
  // Selling token0 realizes P·s token1 each against a fair ref; buying token0 pays P·s against ref.
  const outOverFair = a.zeroForOne ? r * s * keep : keep / (r * s);
  return (1 - outOverFair) * 10_000;
}

/** v4's LPFeeLibrary.DYNAMIC_FEE_FLAG: the key's fee field then carries no fee. */
const DYNAMIC_FEE_FLAG = 0x800000;

/**
 * The shortfall of an operator's pre-swap when it reaches the oracle's `maxDeviationBps`, else undefined
 * — also when there is no swap, no reference or no bound to measure it against (an owner passes none).
 */
export function swapOverOracleBudget(a: {
  feePips: number;
  sqrtPriceX96: bigint;
  referenceTick?: number;
  maxDeviationBps?: number;
  swap?: { zeroForOne: boolean; swapAmountIn: bigint };
  liquidity?: bigint;
  slippageBps: number;
}): number | undefined {
  if (a.referenceTick === undefined || a.maxDeviationBps === undefined || !a.swap || a.swap.swapAmountIn <= 0n) return undefined;
  const bps = oracleSwapShortfallBps({ ...a, referenceTick: a.referenceTick, ...a.swap });
  return bps !== undefined && bps >= a.maxDeviationBps ? bps : undefined;
}
