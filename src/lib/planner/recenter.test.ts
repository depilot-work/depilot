import { describe, it, expect } from "vitest";
import { positionView } from "@/test/fixtures";
import { planRecenter, defaultRecenterRange, recenterPreSwap } from "./recenter";
import { estimateSwapOut } from "./volatileAllocate";
import type { PoolKey, PositionView } from "@/lib/types";

const ZERO = "0x0000000000000000000000000000000000000000" as const;
const A = "0xaaaa000000000000000000000000000000000000" as const;
const B = "0xbbbb000000000000000000000000000000000000" as const;
const key: PoolKey = { currency0: A, currency1: B, fee: 3000, tickSpacing: 60, hooks: ZERO };
const Q96 = 1n << 96n;
const SALT = ("0x" + "07".repeat(32)) as `0x${string}`;

describe("defaultRecenterRange", () => {
  it("centers on the current tick and keeps the width (snapped to spacing)", () => {
    // old range [-600, 600] (width 1200), current tick 300, spacing 60
    const r = defaultRecenterRange(300, -600, 600, 60);
    expect(r.upper - r.lower).toBe(1200); // width preserved
    expect((r.lower + r.upper) / 2).toBe(300); // centered on current tick
    expect(r.lower % 60 === 0).toBe(true);
    expect(r.upper % 60 === 0).toBe(true);
  });
  it("snaps an off-grid current tick to spacing", () => {
    const r = defaultRecenterRange(317, -600, 600, 60);
    expect((r.lower + r.upper) / 2).toBe(300); // 317 snaps to 300
  });
});

describe("recenterPreSwap", () => {
  const Q = 1n << 96n; // sqrtPriceX96 at price 1 (tick ~0)
  it("no swap when the new range is symmetric around the current price and holdings are balanced", () => {
    // price 1, balanced holdings, symmetric range → already ~50/50 → no swap
    const s = recenterPreSwap({ amount0: 1_000_000n, amount1: 1_000_000n, sqrtPriceX96: Q }, -600, 600);
    expect(s).toBeUndefined();
  });
  it("single-sided token0 into a symmetric range → swaps token0 → token1", () => {
    const s = recenterPreSwap({ amount0: 1_000_000n, amount1: 0n, sqrtPriceX96: Q }, -600, 600);
    expect(s?.zeroForOne).toBe(true);
    expect(s!.swapAmountIn).toBeGreaterThan(0n);
    expect(s!.swapAmountIn).toBeLessThan(1_000_000n);
  });
  it("a range entirely ABOVE the current price wants all token0 → swaps token1 → token0", () => {
    const s = recenterPreSwap({ amount0: 0n, amount1: 1_000_000n, sqrtPriceX96: Q }, 600, 1200);
    expect(s?.zeroForOne).toBe(false);
    expect(s!.swapAmountIn).toBeGreaterThan(0n);
  });

  // The leg's own `swapPriceLimit` scales √P by the slippage figure, so a pre-swap that moves the price
  // further than that partially fills and the manager answers SwapSlippage. That is what a rebalancing
  // swap does in a thin pool, and nothing used to bound it for an owner.
  describe("bounded by the leg's own price limit", () => {
    const freed = { amount0: 1_000_000n, amount1: 0n, sqrtPriceX96: Q };
    const unbounded = () => recenterPreSwap(freed, -600, 600)!.swapAmountIn;

    it("clamps the swap in a pool too thin to absorb it", () => {
      const s = recenterPreSwap(freed, -600, 600, { poolLiquidity: 1_000_000n, priceLimitBps: 50 })!;
      expect(s.clamped).toBe(true);
      expect(s.swapAmountIn).toBeLessThan(unbounded());
    });

    it("leaves the swap alone when the pool is deep enough", () => {
      const s = recenterPreSwap(freed, -600, 600, { poolLiquidity: 10n ** 12n, priceLimitBps: 50 })!;
      expect(s.clamped).toBe(false);
      expect(s.swapAmountIn).toBe(unbounded());
    });

    it("bounds nothing without a liquidity read — an absent limit, not a zero one", () => {
      const s = recenterPreSwap(freed, -600, 600, { priceLimitBps: 50 })!;
      expect(s.clamped).toBe(false);
      expect(s.swapAmountIn).toBe(unbounded());
    });

    // Both bounds exist for different reasons; whichever is tighter is the one that must apply.
    it("takes the tighter of the price limit and the operator spot guard", () => {
      const poolLiquidity = 10n ** 9n;
      const priceOnly = recenterPreSwap(freed, -600, 600, { poolLiquidity, priceLimitBps: 50 })!;
      const both = recenterPreSwap(freed, -600, 600, { poolLiquidity, priceLimitBps: 50, spotToleranceBps: 5 })!;
      expect(both.swapAmountIn).toBeLessThan(priceOnly.swapAmountIn);
    });
  });
});

const pos = (over: Partial<PositionView> = {}): PositionView =>
  positionView({ salt: SALT, key, amount0: 1_000_000_000n, amount1: 1_000_000_000n, ...over });

describe("planRecenter", () => {
  it("keeps the salt, sets the new range, and floors minLiquidity from freed amounts", () => {
    const p = planRecenter(pos(), -120, 120, { slippageBps: 50 });
    expect(p.salt).toBe(SALT);
    expect(p.newTickLower).toBe(-120);
    expect(p.newTickUpper).toBe(120);
    expect(p.minLiquidity).toBeGreaterThan(0n);
  });

  it("no rebalancing swap by default", () => {
    const p = planRecenter(pos(), -120, 120);
    expect(p.swapAmountIn).toBe(0n);
    expect(p.swapPriceLimit).toBe(0n);
    expect(p.minAmountOut).toBe(0n);
  });

  it("sizes a rebalancing swap: price limit + minAmountOut", () => {
    const p = planRecenter(pos(), -120, 120, { preSwap: { zeroForOne: true, swapAmountIn: 1_000_000n } });
    expect(p.swapAmountIn).toBe(1_000_000n);
    expect(p.swapPriceLimit).toBeGreaterThan(0n);
    expect(p.minAmountOut).toBeGreaterThan(0n);
    expect(p.minAmountOut).toBeLessThanOrEqual(estimateSwapOut(Q96, true, 1_000_000n, 3000));
  });
});

describe("defaultRecenterRange — centred on the reference for an operator", () => {
  // A pool that has drifted from the feeds is the case that matters: centring on its tick is what
  // produces a midpoint the manager rejects, and it is also exactly when someone wants to recenter.
  it("centres on the reference tick when one is given, keeping the width", () => {
    const onPool = defaultRecenterRange(1000, 900, 1100, 60);
    const onRef = defaultRecenterRange(1000, 900, 1100, 60, 400);
    expect(onRef.upper - onRef.lower).toBe(onPool.upper - onPool.lower);
    expect((onRef.lower + onRef.upper) / 2).toBe(420); // 400 snapped to spacing 60
    expect((onPool.lower + onPool.upper) / 2).toBe(1020);
  });

  it("falls back to the pool tick when there is no reference — the owner's case", () => {
    expect(defaultRecenterRange(1000, 900, 1100, 60, undefined)).toEqual(defaultRecenterRange(1000, 900, 1100, 60));
  });
});
