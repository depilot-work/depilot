import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import type { PositionView } from "@/lib/types";
import { avgDailyFees, feeAprPct, idleUsd, positionsTvl } from "@/lib/valuation";

const A = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as Address;
const B = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as Address;
// A = 6-decimal stable (USDC-like), B = 18-decimal stable (DAI-like).
const get = (a: Address) => ({ decimals: a === A ? 6 : 18 });

function pos(p: Partial<PositionView> & Pick<PositionView, "amount0" | "amount1">): PositionView {
  return {
    salt: "0x0",
    key: { currency0: A, currency1: B, fee: 0, tickSpacing: 0, hooks: A } as PositionView["key"],
    tickLower: 0,
    tickUpper: 0,
    liquidity: 0n,
    openedAt: 0n,
    sqrtPriceX96: 0n,
    fees0: 0n,
    fees1: 0n,
    ...p,
  };
}

describe("idleUsd", () => {
  it("sums per-token idle across mixed decimals", () => {
    // 1_000000 (6dp) = $1 ; 2_000000000000000000 (18dp) = $2
    expect(idleUsd([A, B], [1_000000n, 2_000000000000000000n], get)).toBeCloseTo(3);
  });
  it("treats a missing balance as zero", () => {
    expect(idleUsd([A, B], [1_000000n], get)).toBeCloseTo(1);
  });
  it("returns 0 for undefined inputs", () => {
    expect(idleUsd(undefined, [1n], get)).toBe(0);
    expect(idleUsd([A], undefined, get)).toBe(0);
  });
  it("returns 0 for empty token list", () => {
    expect(idleUsd([], [], get)).toBe(0);
  });
});

describe("positionsTvl", () => {
  it("sums both legs across positions", () => {
    const positions = [
      pos({ amount0: 1_000000n, amount1: 1_000000000000000000n }), // $1 + $1
      pos({ amount0: 5_000000n, amount1: 0n }), // $5
    ];
    expect(positionsTvl(positions, get)).toBeCloseTo(7);
  });
  it("returns 0 for undefined", () => {
    expect(positionsTvl(undefined, get)).toBe(0);
  });
});

describe("avgDailyFees", () => {
  it("averages the daily fees", () => {
    expect(avgDailyFees([{ feesUsd: 10 }, { feesUsd: 20 }, { feesUsd: 30 }])).toBe(20);
  });
  it("returns 0 for empty or undefined", () => {
    expect(avgDailyFees([])).toBe(0);
    expect(avgDailyFees(undefined)).toBe(0);
  });
});

describe("feeAprPct", () => {
  it("annualises average daily fees over TVL", () => {
    // avg 1/day over 100 TVL → 1/100 * 365 * 100 = 365%
    expect(feeAprPct([{ feesUsd: 1 }], 100)).toBeCloseTo(365);
  });
  it("is undefined when TVL is non-positive", () => {
    expect(feeAprPct([{ feesUsd: 1 }], 0)).toBeUndefined();
    expect(feeAprPct([{ feesUsd: 1 }], -5)).toBeUndefined();
  });
});
