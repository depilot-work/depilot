import { describe, expect, it } from "vitest";
import { redeployShare } from "./recenter";

// The executor's narrowing of 8453/0x2960…b7bc, position 0x6e7e…, on 09.12 (task_289): the balancing
// swap was cut to zero by the oracle's spot bound, and the new range took back about a quarter.
const freed = { amount0: 6137312875015662n, amount1: 1158793n, sqrtPriceX96: 2997216784498246235472992n };

describe("redeployShare", () => {
  it("is about a quarter when the swap was cut to nothing", () => {
    expect(redeployShare(freed, undefined, 20000, -204400, -202800)).toBeCloseTo(0.28, 1);
  });

  it("is close to one when the swap balances the freed amounts", () => {
    // sell the ETH surplus: what the range wants in token0 at this price
    const share = redeployShare(freed, { zeroForOne: true, swapAmountIn: 2_400_000_000_000_000n }, 20000, -204400, -202800)!;
    expect(share).toBeGreaterThan(0.95);
  });

  it("is one for a one-sided range below the price", () => {
    expect(redeployShare({ ...freed, amount0: 0n }, undefined, 500, -210000, -209000)).toBe(1);
  });
});
