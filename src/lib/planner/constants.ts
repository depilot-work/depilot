// Planner-wide defaults that used to be repeated as literals (the audit's M3). One figure per meaning:
// a `?? 50` in five planners and a `"50"` in five forms drift apart the first time one of them changes.

/**
 * The slippage figure every write starts from when the user or agent gives none: the price tolerance of
 * the add's `minLiquidity` band, the √P offset of the swap's `swapPriceLimit` and the cut off
 * `minAmountOut` (priceBand.ts explains how one number means three things). MCP's
 * `policy.defaultSlippageBps` defaults to the same value.
 */
export const DEFAULT_SLIPPAGE_BPS = 50;

/**
 * The price tolerance of a Stable add's `minLiquidity` floor — kept apart from the swap slippage above.
 * The owner's Stable add has no oracle gate (StableLPManager `_guardSwap` returns early for the owner),
 * so on an owner's top-up or reinvest this floor is the ONLY price guard: whatever band it tolerates is
 * the room a sandwich gets. Reusing the 50 bps swap figure let the add through 50 bps off spot, where
 * the old "L × (1 − 50 bps)" floor had held it to ~0.5 bps on a ±100-tick range (review of task_140).
 * 5 bps still clears the few ticks of USDC/USDT noise that reverted every top-up (the audit's R2): on a
 * ±100-tick range the floor sits ~3 % under the estimate instead of a third.
 */
export const DEFAULT_STABLE_FLOOR_BPS = 5;

/**
 * The ceiling of every price tolerance / slippage field in the forms — the same 1000 bps SwapIdleCard
 * already held its field to. A tolerance is a guard: 10 % of price is far past any honest use of it,
 * and past 10 000 bps the band's lower edge is a negative price (task_154).
 */
export const MAX_TOLERANCE_BPS = 1_000;

/**
 * A typed tolerance as the planners may take it: non-finite → 0, negative → 0 (a negative figure put
 * the Volatile swap limit on the wrong side of the price), above MAX_TOLERANCE_BPS → the ceiling, and a
 * whole number of bps — the planners turn it into a BigInt in render, and `12.5` (or `0.5` from someone
 * thinking in percent) threw there and took the manager route down (task_161).
 * Callers keep their own `|| DEFAULT_…` for the empty / zero field.
 */
export function clampToleranceBps(bps: number): number {
  if (!Number.isFinite(bps)) return 0;
  return Math.round(Math.min(MAX_TOLERANCE_BPS, Math.max(0, bps)));
}

/**
 * How far a concentrated position's COMPOSITION may rotate between the read a plan is built from and
 * the block it mines in — the margin every plan that declares amounts freed from a position holds
 * back. Composition is the leveraged quantity: it moves several times faster than the price that
 * drives it (roughly 5× on a ±20% band, more as the band narrows), so this is a fraction of a percent
 * of price, not 1.5% of it. Sized against the withdraw incident that introduced it — a 1.4% rotation
 * (task_050, withdraw.ts has the full account). Move used to shade by the 50 bps slippage figure,
 * which measures price, not composition (the audit's U8).
 *
 * What it costs is dust: what is held back stays idle on the manager for the next allocate.
 */
export const COMPOSITION_DRIFT_BPS = 150;

/** v4's LPFeeLibrary.DYNAMIC_FEE_FLAG: the key's fee field then carries no fee. */
export const DYNAMIC_FEE_FLAG = 0x800000;

/**
 * A pool's LP fee in bps, read off its key — undefined for a dynamic-fee pool, whose key carries a
 * flag rather than a fee (read literally it is 83 886 bps, which is how a flag turns into a negative
 * floor).
 */
export function poolFeeBps(feePips: number): number | undefined {
  if (feePips & DYNAMIC_FEE_FLAG) return undefined;
  return feePips / 100;
}
