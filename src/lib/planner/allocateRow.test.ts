import { describe, it, expect } from "vitest";
import { buildAllocLeg, type AllocRowInput } from "./allocateRow";
import { getSqrtRatioAtTick, getLiquidityForAmounts } from "./allocate";
import type { PoolKey } from "@/lib/types";

const ZERO = "0x0000000000000000000000000000000000000000" as const;
const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" as const;
const USDT = "0xdAC17F958D2ee523a2206206994597C13D831ec7" as const;
const Q96 = 1n << 96n;

const key: PoolKey = { currency0: USDC, currency1: USDT, fee: 100, tickSpacing: 1, hooks: ZERO };
const base = (over: Partial<AllocRowInput> = {}): AllocRowInput => ({
  key,
  tickLower: -100,
  tickUpper: 100,
  sqrtPriceX96: Q96,
  usd: 100,
  dec0: 6,
  dec1: 6,
  sym0: "USDC",
  sym1: "USDT",
  idle0: 1_000_000_000n, // 1000 each, plenty
  idle1: 1_000_000_000n,
  ...over,
});

describe("buildAllocLeg", () => {
  // Review of task_140: the swap slippage used to size the no-swap floor too, and for the owner that
  // floor is the add's only price guard. The two figures are separate now.
  it("sizes the no-swap floor on floorBps, not on the swap slippage", () => {
    const tight = buildAllocLeg(base({ slippageBps: 50 }))!.leg.minLiquidity;
    expect(buildAllocLeg(base({ slippageBps: 500 }))!.leg.minLiquidity).toBe(tight);
    expect(buildAllocLeg(base({ floorBps: 50 }))!.leg.minLiquidity).toBeLessThan(tight);
  });

  // task_154: "15000" in Advanced used to throw out of the row's render (√ of a negative price).
  it("takes a floor tolerance past 10 000 bps without throwing", () => {
    expect(() => buildAllocLeg(base({ floorBps: 15_000 }))).not.toThrow();
    expect(buildAllocLeg(base({ floorBps: 15_000 }))!.leg.minLiquidity).toBeGreaterThanOrEqual(0n);
  });

  // task_161: a fractional slippage threw out of the row's render (BigInt in swapPriceLimit).
  it("takes a fractional swap slippage on a pre-swap leg without throwing", () => {
    const r = buildAllocLeg(base({ idle1: 0n, idle0: 200_000_000n, slippageBps: 12.5 }))!;
    expect(r.leg.swapAmountIn).toBeGreaterThan(0n);
    expect(r.leg.swapPriceLimit).toBe((Q96 * (10_000n - 13n)) / 10_000n);
  });

  it("usd <= 0 → null", () => {
    expect(buildAllocLeg(base({ usd: 0 }))).toBeNull();
    expect(buildAllocLeg(base({ usd: -5 }))).toBeNull();
  });

  it("both sides funded → no swap, LP at 97% of the $1-par half", () => {
    const r = buildAllocLeg(base())!;
    expect(r.swapUsd).toBe(0);
    expect(r.swapShort).toBe("");
    expect(r.leg.swapAmountIn).toBe(0n);
    // half = $50 → 50e6 ; 97% = 48.5e6
    expect(r.lp0).toBe(48_500_000n);
    expect(r.lp1).toBe(48_500_000n);
    expect(r.leg.amount0Desired).toBe(48_500_000n);
    expect(r.leg.minLiquidity).toBeGreaterThan(0n);
  });

  it("short token1 → swaps token0→token1 (zeroForOne), produces sym1", () => {
    const r = buildAllocLeg(base({ idle1: 0n, idle0: 200_000_000n }))!;
    expect(r.leg.zeroForOne).toBe(true);
    expect(r.leg.swapAmountIn).toBe(50_000_000n); // need0
    expect(r.swapUsd).toBe(50);
    expect(r.swapShort).toBe("USDT");
    expect(r.leg.swapPriceLimit).toBe((Q96 * 9_950n) / 10_000n); // 50bps lower bound
    expect(r.leg.minLiquidity).toBe(0n); // swap legs drop the floor
  });

  it("short token0 → swaps token1→token0 (oneForZero), produces sym0", () => {
    const r = buildAllocLeg(base({ idle0: 0n, idle1: 200_000_000n }))!;
    expect(r.leg.zeroForOne).toBe(false);
    expect(r.leg.swapAmountIn).toBe(50_000_000n); // need1
    expect(r.swapShort).toBe("USDC");
    expect(r.leg.swapPriceLimit).toBe((Q96 * 10_050n) / 10_000n); // 50bps upper bound
  });

  it("handles mixed decimals (DAI 18dp / USDC 6dp)", () => {
    const r = buildAllocLeg(base({ dec0: 18, sym0: "DAI", idle0: 10n ** 21n }))!;
    expect(r.lp0).toBe((50n * 10n ** 18n * 97n) / 100n); // 48.5 DAI
    expect(r.lp1).toBe(48_500_000n); // 48.5 USDC
  });

  it("no price source (sqrtPriceX96=0) → swap price-limit left 0", () => {
    const r = buildAllocLeg(base({ idle1: 0n, idle0: 200_000_000n, sqrtPriceX96: 0n }))!;
    expect(r.leg.swapAmountIn).toBeGreaterThan(0n);
    expect(r.leg.swapPriceLimit).toBe(0n);
  });

  it("does not swap when the abundant side can't cover need0+need1", () => {
    // token1 short but token0 also can't fund the swap → fall back to plain (no swap)
    const r = buildAllocLeg(base({ idle1: 0n, idle0: 60_000_000n }))!;
    expect(r.leg.swapAmountIn).toBe(0n);
    expect(r.swapUsd).toBe(0);
  });

  describe("used0/used1 (what the leg draws from idle, for the over-spend guard)", () => {
    it("no swap → used = LP amounts", () => {
      const r = buildAllocLeg(base())!;
      expect(r.used0).toBe(r.lp0);
      expect(r.used1).toBe(r.lp1);
    });

    it("short token1 (zeroForOne) → token0 pays the swap + its LP; token1 comes from the swap", () => {
      const r = buildAllocLeg(base({ idle1: 0n, idle0: 200_000_000n }))!;
      expect(r.used0).toBe(r.lp0 + r.leg.swapAmountIn);
      expect(r.used1).toBe(0n);
    });

    it("short token0 (oneForZero) → token1 pays the swap + its LP; token0 comes from the swap", () => {
      const r = buildAllocLeg(base({ idle0: 0n, idle1: 200_000_000n }))!;
      expect(r.used1).toBe(r.lp1 + r.leg.swapAmountIn);
      expect(r.used0).toBe(0n);
    });

    // The bug this replaced: a manager holding only one of the two stables could never allocate in
    // "All idle" mode. The row planned a pre-swap to cover the missing side, then the plan counted
    // that side against an idle balance of zero and blocked itself.
    it("a manager holding only one stable draws nothing of the other", () => {
      const r = buildAllocLeg(base({ usd: 5, idle0: 0n, idle1: 9_970_000n }))!;
      expect(r.leg.swapAmountIn).toBeGreaterThan(0n);
      expect(r.used0).toBe(0n); // ≤ idle0 (0) — no longer a false over-spend
      expect(r.used1).toBeLessThanOrEqual(9_970_000n);
    });

    it("restates the swap output at the other side's decimals (DAI 18dp / USDC 6dp)", () => {
      const r = buildAllocLeg(base({ dec0: 18, sym0: "DAI", idle0: 0n, idle1: 200_000_000n }))!;
      // 50 USDC in → 50 DAI out, which covers the 48.5 DAI LP side entirely.
      expect(r.used0).toBe(0n);
      expect(r.used1).toBe(r.lp1 + r.leg.swapAmountIn);
    });

    it("a manual swap too small to cover the other side leaves the remainder on idle", () => {
      // Override swaps only 10 USDC while the token1 LP side needs 48.5 → 38.5 must come from idle.
      const r = buildAllocLeg(base({ swapOverride: { zeroForOne: true, swapAmountIn: 10_000_000n } }))!;
      expect(r.used1).toBe(r.lp1 - 10_000_000n);
      expect(r.used0).toBe(r.lp0 + 10_000_000n);
    });
  });

  describe("forceSwapFrom (single-source / allocateFrom mode)", () => {
    it("forceSwapFrom=0 swaps token0→token1 even when both sides are funded", () => {
      // idle1 is plentiful, so auto mode would NOT swap — but single-source must.
      const r = buildAllocLeg(base({ forceSwapFrom: 0 }))!;
      expect(r.leg.zeroForOne).toBe(true);
      expect(r.leg.swapAmountIn).toBeGreaterThan(0n);
      expect(r.swapShort).toBe("USDT");
      // only the source (token0) is consumed: LP side + swap input
      expect(r.used0).toBe(r.lp0 + r.leg.swapAmountIn);
      // the other side's LP is covered by the swap output (≤ swap input at ~1:1), so it costs no idle
      expect(r.lp1).toBeLessThanOrEqual(r.leg.swapAmountIn);
      expect(r.used1).toBe(0n);
    });

    it("forceSwapFrom=1 swaps token1→token0", () => {
      const r = buildAllocLeg(base({ forceSwapFrom: 1 }))!;
      expect(r.leg.zeroForOne).toBe(false);
      expect(r.swapShort).toBe("USDC");
      expect(r.used1).toBe(r.lp1 + r.leg.swapAmountIn);
      expect(r.lp0).toBeLessThanOrEqual(r.leg.swapAmountIn);
      expect(r.used0).toBe(0n);
    });
  });

  describe("swapOverride (advanced manual pre-swap)", () => {
    it("zeroForOne override → used0 includes the swap input, minLiquidity dropped", () => {
      // Both sides funded → auto would NOT swap; the override forces it.
      const r = buildAllocLeg(base({ swapOverride: { zeroForOne: true, swapAmountIn: 20_000_000n } }))!;
      expect(r.leg.zeroForOne).toBe(true);
      expect(r.leg.swapAmountIn).toBe(20_000_000n);
      expect(r.leg.minLiquidity).toBe(0n);
      expect(r.used0).toBe(r.lp0 + 20_000_000n);
      expect(r.used1).toBe(r.lp1 - 20_000_000n); // the swap covers 20 of the 48.5 token1 LP side
      expect(r.swapShort).toBe("USDT");
      expect(r.leg.swapPriceLimit).toBe((Q96 * 9_950n) / 10_000n); // derived 50bps lower bound
    });

    it("oneForZero override → used1 includes the swap input, produces sym0", () => {
      const r = buildAllocLeg(base({ swapOverride: { zeroForOne: false, swapAmountIn: 15_000_000n } }))!;
      expect(r.leg.zeroForOne).toBe(false);
      expect(r.used1).toBe(r.lp1 + 15_000_000n);
      expect(r.used0).toBe(r.lp0 - 15_000_000n);
      expect(r.swapShort).toBe("USDC");
      expect(r.leg.swapPriceLimit).toBe((Q96 * 10_050n) / 10_000n); // derived 50bps upper bound
    });

    it("explicit swapPriceLimit is respected over the derived one", () => {
      const r = buildAllocLeg(
        base({ swapOverride: { zeroForOne: true, swapAmountIn: 10_000_000n, swapPriceLimit: 12345n } }),
      )!;
      expect(r.leg.swapPriceLimit).toBe(12345n);
    });

    it("takes precedence over forceSwapFrom", () => {
      const r = buildAllocLeg(
        base({ forceSwapFrom: 0, swapOverride: { zeroForOne: false, swapAmountIn: 5_000_000n } }),
      )!;
      expect(r.leg.zeroForOne).toBe(false); // override direction, not forceSwapFrom's
    });
  });
});

// task_124: a stable band is fixed at `initialize` while the price drifts, so half/half is only right
// while the price sits at the band's middle. Drifted to the upper third, the band wants mostly token1.
describe("buildAllocLeg splits by the range", () => {
  it("a drifted price asks for less token0, and both sides then bind together", () => {
    const sqrtP = getSqrtRatioAtTick(50); // 0.5% above parity in a ±1% band
    const r = buildAllocLeg(base({ sqrtPriceX96: sqrtP }))!;
    expect(r.lp0).toBeLessThan(r.lp1);
    const sqrtA = getSqrtRatioAtTick(-100);
    const sqrtB = getSqrtRatioAtTick(100);
    const l0 = getLiquidityForAmounts(sqrtP, sqrtA, sqrtB, r.lp0, 10n ** 30n);
    const l1 = getLiquidityForAmounts(sqrtP, sqrtA, sqrtB, 10n ** 30n, r.lp1);
    // Within the $1-par assumption the module runs on: the pool prices token0 at 1.005 here.
    expect(Math.abs(Number(l0) / Number(l1) - 1)).toBeLessThan(0.01);
  });

  it("an unknown range keeps half/half", () => {
    const r = buildAllocLeg(base({ tickLower: undefined, tickUpper: undefined, sqrtPriceX96: getSqrtRatioAtTick(50) }))!;
    expect(r.lp0).toBe(r.lp1);
  });

  it("single-source swaps exactly the other side's share", () => {
    const r = buildAllocLeg(base({ sqrtPriceX96: getSqrtRatioAtTick(50), forceSwapFrom: 0 }))!;
    expect(r.leg.zeroForOne).toBe(true);
    expect(r.leg.swapAmountIn * 97n / 100n).toBe(r.lp1);
  });
});
