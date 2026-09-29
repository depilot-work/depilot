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
  slippageBps?: number; // bounds the pre-swap (swapPriceLimit); default DEFAULT_SLIPPAGE_BPS
  floorBps?: number; // price tolerance of the no-swap minLiquidity floor; default DEFAULT_STABLE_FLOOR_BPS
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

/** The fraction of a Stable row's USD that goes to currency0 — see `buildAllocLeg`. */
export function stableShare0(p: { tickLower?: number; tickUpper?: number; sqrtPriceX96: bigint }): number {
  // The add mints min(L0, L1), so the split follows the range: at the geometric middle of a band
  // that is half/half, anywhere else it is not, and a stable band is fixed at `initialize` while the
  // price drifts. Without a range or a price there is nothing to shape against — half/half.
  const known = p.tickLower !== undefined && p.tickUpper !== undefined && p.sqrtPriceX96 > 0n;
  return known ? rangeShare0(p.sqrtPriceX96, getSqrtRatioAtTick(p.tickLower!), getSqrtRatioAtTick(p.tickUpper!)) : 0.5;
}

/**
 * A Stable row's token figures, all at $1-par: each side's whole need, the 97% that is LPed, and the
 * pre-swap that produces one side's whole need in the paying side's units. Shared by the row builder
 * and the batch's idle split (stableIdleBudget.ts), so the split reserves exactly what the row draws.
 */
export type StableRowSizing = {
  need0: bigint;
  need1: bigint;
  lp0: bigint;
  lp1: bigint;
  swap0for1: bigint; // currency0 in, for currency1's whole need
  swap1for0: bigint; // currency1 in, for currency0's whole need
  dec0: number;
  dec1: number;
};

export function stableRowSizing(p: { usd: number; share0: number; dec0: number; dec1: number }): StableRowSizing {
  const usd0 = p.usd * p.share0;
  const usd1 = p.usd - usd0;
  // $1-par: the USD share IS the token amount. `usdToUnits` rather than a decimal string — the string
  // route silently truncated anything past 6 fractional digits and broke outright on the exponential
  // notation `Number.toString` produces below 1e-6 (see lib/planner/units.ts).
  const need0 = usdToUnits(usd0, 1, p.dec0);
  const need1 = usdToUnits(usd1, 1, p.dec1);
  return {
    need0,
    need1,
    lp0: (need0 * 97n) / 100n,
    lp1: (need1 * 97n) / 100n,
    swap0for1: atDecimals(need1, p.dec1, p.dec0),
    swap1for0: atDecimals(need0, p.dec0, p.dec1),
    dec0: p.dec0,
    dec1: p.dec1,
  };
}

/**
 * The auto-mode decision: which side (if any) pre-swaps into the other, given the idle the row sees.
 * A side swaps only when the other is short of its whole need AND this side covers its own LP amount
 * plus the swap input, both in ITS units — the previous `need0 + need1` added two different decimals,
 * so on a cross-decimal pair (DAI 18dp / USDC 6dp) the bound was ~1e12 times too high and the branch
 * could never be taken.
 */
export function autoSwapFrom(s: StableRowSizing, idle0: bigint, idle1: bigint): 0 | 1 | undefined {
  if (idle1 < s.need1 && idle0 >= s.lp0 + s.swap0for1) return 0;
  if (idle0 < s.need0 && idle1 >= s.lp1 + s.swap1for0) return 1;
  return undefined;
}

// What a leg draws from idle — not what it deposits. The pre-swap mints the other side inside the
// same transaction, so that side is funded by the swap output and only its shortfall (if any) comes
// from the manager's balance. Auto/single-source sizing swaps a side's whole share while LPing 97% of
// it, so there the shortfall is zero; an Advanced manual swap can be smaller, and then the remainder
// genuinely does come from idle.
//
// Counting the swap-produced side against idle regardless is what made "All idle" unusable for a
// manager holding only one of the two stables: the row planned a pre-swap to cover the missing side,
// and the plan then rejected itself for not already holding it.
export function stableDraw(
  s: Pick<StableRowSizing, "lp0" | "lp1" | "dec0" | "dec1">,
  swap?: { zeroForOne: boolean; swapAmountIn: bigint },
): { used0: bigint; used1: bigint } {
  if (!swap || swap.swapAmountIn === 0n) return { used0: s.lp0, used1: s.lp1 };
  if (swap.zeroForOne) {
    const out = atDecimals(swap.swapAmountIn, s.dec0, s.dec1);
    return { used0: s.lp0 + swap.swapAmountIn, used1: s.lp1 > out ? s.lp1 - out : 0n };
  }
  const out = atDecimals(swap.swapAmountIn, s.dec1, s.dec0);
  return { used0: s.lp0 > out ? s.lp0 - out : 0n, used1: s.lp1 + swap.swapAmountIn };
}

export function buildAllocLeg(p: AllocRowInput): AllocRowResult | null {
  if (p.usd <= 0) return null;
  const bps = p.slippageBps ?? DEFAULT_SLIPPAGE_BPS;
  const share0 = stableShare0(p);
  const sizing = stableRowSizing({ usd: p.usd, share0, dec0: p.dec0, dec1: p.dec1 });
  const { lp0, lp1, swap0for1, swap1for0 } = sizing;
  const usd0 = p.usd * share0;
  const usd1 = p.usd - usd0;

  let zeroForOne = false;
  let swapAmountIn = 0n;
  let swapUsd = 0;
  // Single-source (allocateFrom) pins the side; otherwise the idle this row was handed decides.
  const from = p.forceSwapFrom ?? autoSwapFrom(sizing, p.idle0, p.idle1);
  if (p.swapOverride) {
    // Advanced manual override: pin the pre-swap directly, ignore the auto/forceSwapFrom heuristics.
    zeroForOne = p.swapOverride.zeroForOne;
    swapAmountIn = p.swapOverride.swapAmountIn;
    // USD estimate of the swapped leg ($1-par): the FROM-side token amount at its decimals.
    swapUsd = Number(swapAmountIn) / 10 ** (zeroForOne ? p.dec0 : p.dec1);
  } else if (from === 0) {
    // swap token0 → token1 for the token1 share
    zeroForOne = true;
    swapAmountIn = swap0for1;
    swapUsd = usd1;
  } else if (from === 1) {
    // swap token1 → token0 for the token0 share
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
    floorBps: p.floorBps,
  });
  if (swapAmountIn > 0n) {
    // Only the limit: a Stable leg has no minAmountOut field for the rest of the shared guard.
    const derived = p.sqrtPriceX96
      ? guardPreSwap({ sqrtPriceX96: p.sqrtPriceX96, feePips: p.key.fee, slippageBps: bps, preSwap: { zeroForOne, swapAmountIn } }).swapPriceLimit
      : 0n;
    const limit = p.swapOverride?.swapPriceLimit ?? derived;
    leg = { ...leg, zeroForOne, swapAmountIn, swapPriceLimit: limit, minLiquidity: 0n };
  }
  const { used0, used1 } = stableDraw(sizing, { zeroForOne, swapAmountIn });
  return { leg, swapUsd, lp0, lp1, used0, used1, swapShort: swapUsd > 0 ? (zeroForOne ? p.sym1 : p.sym0) : "" };
}
