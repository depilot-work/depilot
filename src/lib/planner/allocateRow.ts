import type { PoolKey } from "@/lib/types";
import { getSqrtRatioAtTick, planAllocLeg, rangeShare0, type AllocLeg } from "./allocate";
import { usdToUnits } from "./units";
import { guardPreSwap } from "./volatileAllocate";
import { DEFAULT_SLIPPAGE_BPS } from "./constants";

// Pure leg-sizing for a single Allocate row (extracted from the component for testability).
// $1-par; split in the proportion the range asks for at the live price (half/half when the range or
// the price is unknown — task_124); LP at 97% to leave a settle buffer; if one side's idle balance
// is short, pre-swap that side in-pool from the abundant one. Returns null for usd <= 0.

// Advanced-mode manual pre-swap: bypasses the automatic short-side / forceSwapFrom decision and
// pins the swap explicitly. When set, minLiquidity is dropped to 0 (final split is unknown pre-swap).
export type AllocSwapOverride = {
  zeroForOne: boolean;
  swapAmountIn: bigint; // amount of the FROM-side token to pre-swap
  swapPriceLimit?: bigint; // optional; derived from sqrtPriceX96 ± slippage when omitted
};

export type AllocRowInput = {
  key: PoolKey;
  // Undefined when the manager's position range is not knowable — see PlanInput. Then no
  // minLiquidity floor is computed, and the row says so.
  tickLower?: number;
  tickUpper?: number;
  sqrtPriceX96: bigint; // 0n when no price source — swap price-limit then left 0
  usd: number; // total USD to deploy into this pool
  dec0: number;
  dec1: number;
  sym0: string;
  sym1: string;
  idle0: bigint; // idle balance of currency0 on the manager
  idle1: bigint;
  slippageBps?: number; // default DEFAULT_SLIPPAGE_BPS
  // Single-source (allocateFrom) mode: force the pre-swap FROM this side regardless of idle, so the
  // leg consumes only that token (the other side is produced by the swap). 0 = currency0, 1 = currency1.
  forceSwapFrom?: 0 | 1;
  // Advanced mode: explicit pre-swap override. Takes precedence over the auto/forceSwapFrom decision.
  swapOverride?: AllocSwapOverride;
};

export type AllocRowResult = {
  leg: AllocLeg;
  swapUsd: number;
  lp0: bigint;
  lp1: bigint;
  used0: bigint; // currency0 this leg draws from the manager's idle
  used1: bigint; // currency1 this leg draws from the manager's idle
  swapShort: string; // symbol the pre-swap produces (empty when no swap)
};

// Restate a $1-par amount at another token's decimals — how much the pre-swap returns, in the units
// the receiving side is measured in. Both sides are stablecoins here, which is the assumption this
// whole module already runs on (half/half at $1-par).
function atDecimals(amount: bigint, from: number, to: number): bigint {
  if (to === from) return amount;
  return to > from ? amount * 10n ** BigInt(to - from) : amount / 10n ** BigInt(from - to);
}

export function buildAllocLeg(p: AllocRowInput): AllocRowResult | null {
  if (p.usd <= 0) return null;
  const bps = p.slippageBps ?? DEFAULT_SLIPPAGE_BPS;
  // The add mints min(L0, L1), so the split follows the range: at the geometric middle of a band
  // that is half/half, anywhere else it is not, and a stable band is fixed at `initialize` while the
  // price drifts. Without a range or a price there is nothing to shape against — half/half.
  const known = p.tickLower !== undefined && p.tickUpper !== undefined && p.sqrtPriceX96 > 0n;
  const share0 = known
    ? rangeShare0(p.sqrtPriceX96, getSqrtRatioAtTick(p.tickLower!), getSqrtRatioAtTick(p.tickUpper!))
    : 0.5;
  const usd0 = p.usd * share0;
  const usd1 = p.usd - usd0;
  // $1-par: the USD share IS the token amount. `usdToUnits` rather than a decimal string — the string
  // route silently truncated anything past 6 fractional digits and broke outright on the exponential
  // notation `Number.toString` produces below 1e-6 (see lib/planner/units.ts).
  const need0 = usdToUnits(usd0, 1, p.dec0);
  const need1 = usdToUnits(usd1, 1, p.dec1);
  const lp0 = (need0 * 97n) / 100n;
  const lp1 = (need1 * 97n) / 100n;
  // The pre-swap that produces one side's whole need, in the paying side's units.
  const swap0for1 = atDecimals(need1, p.dec1, p.dec0);
  const swap1for0 = atDecimals(need0, p.dec0, p.dec1);

  let zeroForOne = false;
  let swapAmountIn = 0n;
  let swapUsd = 0;
  if (p.swapOverride) {
    // Advanced manual override: pin the pre-swap directly, ignore the auto/forceSwapFrom heuristics.
    zeroForOne = p.swapOverride.zeroForOne;
    swapAmountIn = p.swapOverride.swapAmountIn;
    // USD estimate of the swapped leg ($1-par): the FROM-side token amount at its decimals.
    swapUsd = Number(swapAmountIn) / 10 ** (zeroForOne ? p.dec0 : p.dec1);
  } else if (p.forceSwapFrom === 0) {
    // single-source from currency0: swap token0 → token1 for the token1 share
    zeroForOne = true;
    swapAmountIn = swap0for1;
    swapUsd = usd1;
  } else if (p.forceSwapFrom === 1) {
    // single-source from currency1: swap token1 → token0 for the token0 share
    zeroForOne = false;
    swapAmountIn = swap1for0;
    swapUsd = usd0;
  } else if (p.idle1 < need1 && p.idle0 >= lp0 + swap0for1) {
    // short token1 → swap token0 → token1. The abundant side has to cover its own LP amount plus
    // the swap input, both in ITS units — the previous `need0 + need1` added two different
    // decimals, so on a cross-decimal pair (DAI 18dp / USDC 6dp) the bound was ~1e12 times too
    // high and this branch could never be taken.
    zeroForOne = true;
    swapAmountIn = swap0for1;
    swapUsd = usd1;
  } else if (p.idle0 < need0 && p.idle1 >= lp1 + swap1for0) {
    // short token0 → swap token1 → token0
    zeroForOne = false;
    swapAmountIn = swap1for0;
    swapUsd = usd0;
  }

  let leg = planAllocLeg({
    key: p.key,
    tickLower: p.tickLower,
    tickUpper: p.tickUpper,
    sqrtPriceX96: p.sqrtPriceX96,
    amount0Desired: lp0,
    amount1Desired: lp1,
    slippageBps: bps,
  });
  if (swapAmountIn > 0n) {
    // Only the limit: a Stable leg has no minAmountOut field for the rest of the shared guard.
    const derived = p.sqrtPriceX96
      ? guardPreSwap({ sqrtPriceX96: p.sqrtPriceX96, feePips: p.key.fee, slippageBps: bps, preSwap: { zeroForOne, swapAmountIn } }).swapPriceLimit
      : 0n;
    const limit = p.swapOverride?.swapPriceLimit ?? derived;
    leg = { ...leg, zeroForOne, swapAmountIn, swapPriceLimit: limit, minLiquidity: 0n };
  }
  // What the leg draws from idle — not what it deposits. The pre-swap mints the other side inside
  // the same transaction, so that side is funded by the swap output and only its shortfall (if any)
  // comes from the manager's balance. Auto/single-source sizing swaps a side's whole share while
  // LPing 97% of it, so there the shortfall is zero; an Advanced manual swap can be smaller, and then the
  // remainder genuinely does come from idle.
  //
  // Counting the swap-produced side against idle regardless is what made "All idle" unusable for a
  // manager holding only one of the two stables: the row planned a pre-swap to cover the missing
  // side, and the plan then rejected itself for not already holding it.
  let used0 = lp0;
  let used1 = lp1;
  if (swapAmountIn > 0n) {
    if (zeroForOne) {
      const out = atDecimals(swapAmountIn, p.dec0, p.dec1);
      used0 = lp0 + swapAmountIn;
      used1 = lp1 > out ? lp1 - out : 0n;
    } else {
      const out = atDecimals(swapAmountIn, p.dec1, p.dec0);
      used1 = lp1 + swapAmountIn;
      used0 = lp0 > out ? lp0 - out : 0n;
    }
  }
  return { leg, swapUsd, lp0, lp1, used0, used1, swapShort: swapUsd > 0 ? (zeroForOne ? p.sym1 : p.sym0) : "" };
}
