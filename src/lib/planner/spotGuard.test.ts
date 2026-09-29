import { describe, it, expect } from "vitest";
import { maxPreSwapIn, clampPreSwap, preSwapLimit, oracleSwapShortfallBps, swapOverOracleBudget, SPOT_MARGIN_BPS } from "./spotGuard";
import { getSqrtRatioAtTick } from "./allocate";

const Q96 = 2n ** 96n;
// A 1:1 pool (price 1, so √P = 1) with 1e12 units of active liquidity — round numbers make the
// identity checkable by hand: at √P = 1, moving the price by δ costs about L·δ/2 of either token.
const pool = { sqrtPriceX96: Q96, liquidity: 1_000_000_000_000n };

describe("maxPreSwapIn", () => {
  it("bounds the swap at roughly half the tolerance in price terms", () => {
    // 50 bps tolerance, used at half → a 25 bps price move. At √P = 1 that costs L·(√1.0025 − 1),
    // which is half the price move: ~0.125% of the pool's liquidity.
    const cap = maxPreSwapIn({ ...pool, zeroForOne: false, toleranceBps: 50 })!;
    expect(Number(cap) / Number(pool.liquidity)).toBeCloseTo(0.00125, 5);
  });

  // Not identical, and not expected to be: moving the price down by δ costs slightly more than moving
  // it up by δ, since 1/√(1−δ) − 1 > √(1+δ) − 1. At 25 bps that is a quarter of a percent of the cap.
  it("costs about the same either way at a 1:1 price", () => {
    const up = Number(maxPreSwapIn({ ...pool, zeroForOne: false, toleranceBps: 50 })!);
    const down = Number(maxPreSwapIn({ ...pool, zeroForOne: true, toleranceBps: 50 })!);
    expect(Math.abs(up / down - 1)).toBeLessThan(0.005);
  });

  it("scales with the pool's liquidity", () => {
    const small = maxPreSwapIn({ ...pool, zeroForOne: false, toleranceBps: 50 })!;
    const big = maxPreSwapIn({ ...pool, liquidity: pool.liquidity * 10n, zeroForOne: false, toleranceBps: 50 })!;
    expect(Number(big) / Number(small)).toBeCloseTo(10, 3);
  });

  it("allows a larger swap when the tolerance is wider", () => {
    const tight = maxPreSwapIn({ ...pool, zeroForOne: false, toleranceBps: 25 })!;
    const wide = maxPreSwapIn({ ...pool, zeroForOne: false, toleranceBps: 100 })!;
    expect(wide).toBeGreaterThan(tight);
  });

  // Without a liquidity read there is nothing to compute a bound from, and inventing one would either
  // block a legitimate swap or pretend to protect a swap it cannot measure.
  it.each([
    ["no liquidity read", { liquidity: undefined }],
    ["empty pool", { liquidity: 0n }],
    ["price of zero", { sqrtPriceX96: 0n }],
    ["no tolerance configured", { toleranceBps: 0 }],
  ])("returns undefined: %s", (_name, over) => {
    expect(maxPreSwapIn({ ...pool, zeroForOne: false, toleranceBps: 50, ...over })).toBeUndefined();
  });
});

describe("clampPreSwap", () => {
  it("leaves a swap that already fits", () => {
    expect(clampPreSwap(100n, 200n)).toEqual({ swapAmountIn: 100n, clamped: false });
  });

  it("cuts one that does not, and says so", () => {
    expect(clampPreSwap(500n, 200n)).toEqual({ swapAmountIn: 200n, clamped: true });
  });

  it("does nothing when there is no limit to apply", () => {
    expect(clampPreSwap(500n, undefined)).toEqual({ swapAmountIn: 500n, clamped: false });
  });
});

describe("preSwapLimit", () => {
  const args = { liquidity: pool.liquidity, sqrtPriceX96: pool.sqrtPriceX96, zeroForOne: false, priceLimitBps: 50 };

  it("bounds everyone by the swap's own price limit: twice the √P figure, at 90 %", () => {
    expect(preSwapLimit(args)).toBe(maxPreSwapIn({ ...args, toleranceBps: 100, use: 0.9 }));
  });

  it("takes the tighter spot bound for an operator", () => {
    const spot = maxPreSwapIn({ ...args, toleranceBps: 45 })!;
    expect(preSwapLimit({ ...args, spotToleranceBps: 45 })).toBe(spot);
    expect(spot).toBeLessThan(preSwapLimit(args)!);
  });

  it("keeps the price limit when the spot bound is the looser one", () => {
    expect(preSwapLimit({ ...args, priceLimitBps: 5, spotToleranceBps: 500 })).toBe(maxPreSwapIn({ ...args, toleranceBps: 10, use: 0.9 }));
  });

  it("returns undefined when nothing can be measured", () => {
    expect(preSwapLimit({ ...args, liquidity: undefined, spotToleranceBps: 45 })).toBeUndefined();
  });
});

// task_145 (the audit's R9): with the pool's offset from the reference known, the spot budget is the
// distance to the edge the swap heads for, not half the tolerance from wherever the pool happens to be.
describe("maxPreSwapIn, directional", () => {
  // Where the pool ends up against the reference after `amountIn`, in bps: the single-tick identity run
  // forward, from a pool `offsetBps` off the reference.
  const landsAt = (offsetBps: number, zeroForOne: boolean, amountIn: bigint) => {
    const L = Number(pool.liquidity);
    const move = zeroForOne ? 1 / (1 + Number(amountIn) / L) ** 2 : (1 + Number(amountIn) / L) ** 2; // at √P = 1
    return ((1 + offsetBps / 10_000) * move - 1) * 10_000;
  };

  // The audit's own example: a 45 bps bound, the pool already 30 bps down, a down-swap. The blind half
  // (22.5 bps) lands it at ~52 — SpotPriceOutOfBounds after a "correctly" clamped swap.
  it("leaves only the room that is left when the pool already sits toward the swap's edge", () => {
    const blind = maxPreSwapIn({ ...pool, zeroForOne: true, toleranceBps: 45 })!;
    expect(landsAt(-30, true, blind)).toBeLessThan(-45);
    const aware = maxPreSwapIn({ ...pool, zeroForOne: true, toleranceBps: 45, offsetBps: -30 })!;
    const at = landsAt(-30, true, aware);
    expect(at).toBeGreaterThan(-45 + SPOT_MARGIN_BPS * 0.9);
    expect(at).toBeLessThan(-40);
  });

  it("gives a swap back toward the reference the way across to the far edge", () => {
    const aware = maxPreSwapIn({ ...pool, zeroForOne: true, toleranceBps: 45, offsetBps: 30 })!;
    expect(aware).toBeGreaterThan(maxPreSwapIn({ ...pool, zeroForOne: true, toleranceBps: 45 })!);
    expect(landsAt(30, true, aware)).toBeGreaterThan(-45);
  });

  it("leaves nothing when the pool is already at or past the edge the swap heads for", () => {
    expect(maxPreSwapIn({ ...pool, zeroForOne: true, toleranceBps: 45, offsetBps: -50 })).toBe(0n);
    expect(maxPreSwapIn({ ...pool, zeroForOne: false, toleranceBps: 45, offsetBps: 44 })).toBe(0n);
  });

  it("is the blind budget's geometry at zero offset, with the margin and a 0.9 use", () => {
    const aware = maxPreSwapIn({ ...pool, zeroForOne: false, toleranceBps: 50, offsetBps: 0 })!;
    expect(aware).toBe(maxPreSwapIn({ ...pool, zeroForOne: false, toleranceBps: 50 - SPOT_MARGIN_BPS, use: 0.9 }));
  });
});

describe("preSwapLimit with the spot reference", () => {
  // The pool 30 ticks under the reference; everything else as above.
  const args = { liquidity: pool.liquidity, sqrtPriceX96: getSqrtRatioAtTick(-30), zeroForOne: true, priceLimitBps: 50 };

  it("measures the spot budget from the reference", () => {
    const withRef = preSwapLimit({ ...args, spotToleranceBps: 45, spotReferenceTick: 0 })!;
    const blind = preSwapLimit({ ...args, spotToleranceBps: 45 })!;
    expect(withRef).toBeLessThan(blind);
  });

  it("ignores the reference for an owner (no spot tolerance)", () => {
    expect(preSwapLimit({ ...args, spotReferenceTick: 0 })).toBe(preSwapLimit(args));
  });
});

// The audit's U6: the oracle refuses an operator's swap that realizes more than maxDeviationBps below
// the reference-priced output — fee included.
describe("oracleSwapShortfallBps", () => {
  const at = (tick: number) => getSqrtRatioAtTick(tick);
  const tiny = { swapAmountIn: 1_000n, liquidity: 10n ** 24n, slippageBps: 50 };

  it("is the fee, for a negligible swap in a pool on the reference", () => {
    expect(oracleSwapShortfallBps({ ...tiny, feePips: 3000, sqrtPriceX96: at(0), referenceTick: 0, zeroForOne: true })!).toBeCloseTo(30, 1);
  });

  it("counts the pool's offset for or against the swap", () => {
    // 20 ticks above the reference: a seller of token0 gets ~20 bps more than fair, a buyer pays it.
    const sell = oracleSwapShortfallBps({ ...tiny, feePips: 3000, sqrtPriceX96: at(20), referenceTick: 0, zeroForOne: true })!;
    const buy = oracleSwapShortfallBps({ ...tiny, feePips: 3000, sqrtPriceX96: at(20), referenceTick: 0, zeroForOne: false })!;
    expect(sell).toBeCloseTo(10, 0);
    expect(buy).toBeCloseTo(50, 0);
  });

  it("adds the swap's impact, and falls back to its own worst case without a liquidity read", () => {
    const base = { feePips: 3000, sqrtPriceX96: at(0), referenceTick: 0, zeroForOne: false, slippageBps: 50 };
    // 0.1 % of L lifts √P by 0.1 %: the average price is ~10 bps worse.
    expect(oracleSwapShortfallBps({ ...base, swapAmountIn: 10n ** 9n, liquidity: 10n ** 12n })!).toBeCloseTo(40, 0);
    expect(oracleSwapShortfallBps({ ...base, swapAmountIn: 10n ** 9n })!).toBeCloseTo(80, 0);
  });

  it("has no answer for a dynamic-fee pool, whose key carries no fee", () => {
    expect(oracleSwapShortfallBps({ ...tiny, feePips: 0x800000, sqrtPriceX96: at(0), referenceTick: 0, zeroForOne: true })).toBeUndefined();
  });
});

describe("swapOverOracleBudget", () => {
  const base = { sqrtPriceX96: getSqrtRatioAtTick(0), referenceTick: 0, maxDeviationBps: 100, liquidity: 10n ** 24n, slippageBps: 50 };
  const swap = { zeroForOne: true, swapAmountIn: 1_000n };

  it("flags a 1 % pool, where the fee alone is the budget", () => {
    expect(swapOverOracleBudget({ ...base, feePips: 10_000, swap })).toBeGreaterThanOrEqual(100);
  });

  it("stays quiet under the budget, without a swap, or without a reference or bound", () => {
    expect(swapOverOracleBudget({ ...base, feePips: 3000, swap })).toBeUndefined();
    expect(swapOverOracleBudget({ ...base, feePips: 10_000 })).toBeUndefined();
    expect(swapOverOracleBudget({ ...base, feePips: 10_000, swap: { ...swap, swapAmountIn: 0n } })).toBeUndefined();
    expect(swapOverOracleBudget({ ...base, feePips: 10_000, swap, referenceTick: undefined })).toBeUndefined();
    expect(swapOverOracleBudget({ ...base, feePips: 10_000, swap, maxDeviationBps: undefined })).toBeUndefined();
  });
});
