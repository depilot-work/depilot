import { parseUnits } from "viem";
import type { PoolKey } from "@/lib/types";
import { planAllocLeg, swapPriceLimit, type AllocLeg } from "./allocate";

// Pure leg-sizing for a single Allocate row (extracted from the component for testability).
// $1-par, half/half split; LP at 97% to leave a settle buffer; if one side's idle balance is
// short, pre-swap that side in-pool from the abundant one. Returns null for usd <= 0.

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
  slippageBps?: number; // default 50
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

// parseUnits needs a sane decimal string; cap fractional digits. Shared with volatileAllocate, which
// had a byte-identical copy under a different name — the 6-digit cap has to move in one place.
export function trimDecimals(s: string): string {
  const [i, f = ""] = s.split(".");
  return f ? `${i}.${f.slice(0, 6)}` : i;
}

export function buildAllocLeg(p: AllocRowInput): AllocRowResult | null {
  if (p.usd <= 0) return null;
  const bps = p.slippageBps ?? 50;
  const halfStr = trimDecimals((p.usd / 2).toString());
  const need0 = parseUnits(halfStr, p.dec0);
  const need1 = parseUnits(halfStr, p.dec1);
  const lp0 = (need0 * 97n) / 100n;
  const lp1 = (need1 * 97n) / 100n;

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
    // single-source from currency0: swap token0 → token1 for the other half
    zeroForOne = true;
    swapAmountIn = need0;
    swapUsd = p.usd / 2;
  } else if (p.forceSwapFrom === 1) {
    // single-source from currency1: swap token1 → token0 for the other half
    zeroForOne = false;
    swapAmountIn = need1;
    swapUsd = p.usd / 2;
  } else if (p.idle1 < need1 && p.idle0 >= lp0 + need0) {
    // short token1 → swap token0 → token1. The abundant side has to cover its own LP amount plus
    // the swap input, both in ITS units — the previous `need0 + need1` added two different
    // decimals, so on a cross-decimal pair (DAI 18dp / USDC 6dp) the bound was ~1e12 times too
    // high and this branch could never be taken.
    zeroForOne = true;
    swapAmountIn = need0;
    swapUsd = p.usd / 2;
  } else if (p.idle0 < need0 && p.idle1 >= lp1 + need1) {
    // short token0 → swap token1 → token0
    zeroForOne = false;
    swapAmountIn = need1;
    swapUsd = p.usd / 2;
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
    const derived = p.sqrtPriceX96 ? swapPriceLimit(p.sqrtPriceX96, zeroForOne, bps) : 0n;
    const limit = p.swapOverride?.swapPriceLimit ?? derived;
    leg = { ...leg, zeroForOne, swapAmountIn, swapPriceLimit: limit, minLiquidity: 0n };
  }
  // What the leg draws from idle — not what it deposits. The pre-swap mints the other side inside
  // the same transaction, so that side is funded by the swap output and only its shortfall (if any)
  // comes from the manager's balance. Auto/single-source sizing swaps a whole half while LPing 97%
  // of it, so there the shortfall is zero; an Advanced manual swap can be smaller, and then the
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
