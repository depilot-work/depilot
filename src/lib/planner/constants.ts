// Planner-wide defaults that used to be repeated as literals (the audit's M3). One figure per meaning:
// a `?? 50` in five planners and a `"50"` in five forms drift apart the first time one of them changes.

/**
 * The slippage figure every write starts from when the user or agent gives none: the price tolerance of
 * the add's `minLiquidity` band, the √P offset of the swap's `swapPriceLimit` and the cut off
 * `minAmountOut` (priceBand.ts explains how one number means three things). MCP's
 * `policy.defaultSlippageBps` defaults to the same value.
 */
export const DEFAULT_SLIPPAGE_BPS = 50;
