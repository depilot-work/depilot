import { describe, it, expect } from "vitest";
import { maxPreSwapIn, clampPreSwap, preSwapLimit } from "./spotGuard";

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
