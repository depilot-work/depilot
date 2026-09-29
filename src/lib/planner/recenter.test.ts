import { describe, it, expect } from "vitest";
import { positionView } from "@/test/fixtures";
import { planRecenter, defaultRecenterRange, recenterPreSwap } from "./recenter";
import { rangeAroundTick } from "@/lib/data/pools";
import { estimateSwapOut } from "./volatileAllocate";
import { getAmountsForLiquidity, getSqrtRatioAtTick } from "./allocate";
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
  // The guard is mandatory (R4); without a liquidity read it bounds nothing, which is what the shape
  // tests below want.
  const NO_POOL = { priceLimitBps: 50 };
  it("no swap when the new range is symmetric around the current price and holdings are balanced", () => {
    // price 1, balanced holdings, symmetric range → already ~50/50 → no swap
    const s = recenterPreSwap({ amount0: 1_000_000n, amount1: 1_000_000n, sqrtPriceX96: Q }, -600, 600, NO_POOL);
    expect(s).toBeUndefined();
  });
  it("single-sided token0 into a symmetric range → swaps token0 → token1", () => {
    const s = recenterPreSwap({ amount0: 1_000_000n, amount1: 0n, sqrtPriceX96: Q }, -600, 600, NO_POOL);
    expect(s?.zeroForOne).toBe(true);
    expect(s!.swapAmountIn).toBeGreaterThan(0n);
    expect(s!.swapAmountIn).toBeLessThan(1_000_000n);
  });
  it("a range entirely ABOVE the current price wants all token0 → swaps token1 → token0", () => {
    const s = recenterPreSwap({ amount0: 0n, amount1: 1_000_000n, sqrtPriceX96: Q }, 600, 1200, NO_POOL);
    expect(s?.zeroForOne).toBe(false);
    expect(s!.swapAmountIn).toBeGreaterThan(0n);
  });

  // The leg's own `swapPriceLimit` scales √P by the slippage figure, so a pre-swap that moves the price
  // further than that partially fills and the manager answers SwapSlippage. That is what a rebalancing
  // swap does in a thin pool, and nothing used to bound it for an owner.
  describe("bounded by the leg's own price limit", () => {
    const freed = { amount0: 1_000_000n, amount1: 0n, sqrtPriceX96: Q };
    const unbounded = () => recenterPreSwap(freed, -600, 600, NO_POOL)!.swapAmountIn;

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

// Amounts derived from the liquidity, as the lens reports them: the floor now re-projects the position
// from its range and L (task_140), so a fixture whose amounts disagreed with them would test nothing.
const pos = (over: Partial<PositionView> = {}): PositionView => {
  const base = positionView({ salt: SALT, key, liquidity: 10n ** 12n, ...over });
  const held = getAmountsForLiquidity(base.sqrtPriceX96, getSqrtRatioAtTick(base.tickLower), getSqrtRatioAtTick(base.tickUpper), base.liquidity);
  return { ...base, ...held, ...over };
};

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
    expect(p.minLiquidity).toBeGreaterThan(0n);
    expect(p.swapAmountIn).toBe(1_000_000n);
    expect(p.swapPriceLimit).toBeGreaterThan(0n);
    expect(p.minAmountOut).toBeGreaterThan(0n);
    expect(p.minAmountOut).toBeLessThanOrEqual(estimateSwapOut(Q96, true, 1_000_000n, 3000));
  });
});

describe("defaultRecenterRange — centred on the reference for an operator", () => {
  // A pool that has drifted from the feeds is the case that matters: centring on its tick is what
  // produces a midpoint the manager rejects, and it is also exactly when someone wants to recenter.
  it("centres on the reference tick when one is given, within a spacing of the width", () => {
    const onPool = defaultRecenterRange(1000, 900, 1100, 60);
    const onRef = defaultRecenterRange(1000, 900, 1100, 60, 400);
    // The width may give by one spacing to reach the reference — see the coarse-spacing block below.
    expect(Math.abs(onRef.upper - onRef.lower - (onPool.upper - onPool.lower))).toBeLessThanOrEqual(60);
    expect((onRef.lower + onRef.upper) / 2).toBe(390); // 400 → the nearest reachable midpoint
    expect((onPool.lower + onPool.upper) / 2).toBe(1020);
  });

  it("falls back to the pool tick when there is no reference — the owner's case", () => {
    expect(defaultRecenterRange(1000, 900, 1100, 60, undefined)).toEqual(defaultRecenterRange(1000, 900, 1100, 60));
  });
});

// task_130. With even spacing counts alone the reachable midpoints are a whole spacing apart, so on a
// coarse pool the reference can sit half a spacing from the nearest one and every range the builder
// produced was refused by `maxMidOffsetBps` — though a legal one existed. An odd count shifts the grid
// by half a spacing.
describe("defaultRecenterRange — reaching the reference on a coarse spacing", () => {
  const midpoint = (r: { lower: number; upper: number }) => (r.lower + r.upper) / 2;

  // The case that produced the finding, taken off Arbitrum: reference 67353, spacing 60, width 2000.
  // The even-only builder chose [66360, 68400), midpoint 67380 — 27 bps out, against a 10 bps bound.
  it("reaches a reference that sits between two multiples of the spacing", () => {
    const r = defaultRecenterRange(67351, 66310, 68310, 60, 67353);
    expect(r).toEqual({ lower: 66360, upper: 68340 });
    expect(midpoint(r)).toBe(67350);
    expect(Math.abs(midpoint(r) - 67353)).toBeLessThanOrEqual(10); // inside maxMidOffsetBps
  });

  it("never leaves the midpoint further than half a spacing from the reference", () => {
    for (const spacing of [10, 60, 200]) {
      for (let ref = 0; ref < 2 * spacing; ref++) {
        const r = defaultRecenterRange(ref, 0, 2000, spacing, ref);
        expect(Math.abs(midpoint(r) - ref)).toBeLessThanOrEqual(spacing / 2);
        expect(r.lower % spacing === 0).toBe(true);
        expect(r.upper % spacing === 0).toBe(true);
      }
    }
  });

  it("keeps the even count when it is already the closest — the width the caller asked for", () => {
    // Reference exactly on the grid: the even range is a perfect hit, so nothing is traded away.
    const r = defaultRecenterRange(67380, 66310, 68310, 60, 67380);
    expect(midpoint(r)).toBe(67380);
    expect(r.upper - r.lower).toBe(2040); // 2000 rounded to an even number of spacings
  });

  it("does not spend width on the half-grid for the owner", () => {
    const owner = defaultRecenterRange(67353, 66310, 68310, 60);
    expect(owner.upper - owner.lower).toBe(2040);
    expect(midpoint(owner) % 60).toBe(0); // owner stays on the spacing grid
  });
});

// The audit's R5. Allocate's new-position band (VolatilePoolTile, MCP buildLeg) is 200 spacings. The
// pool band — `rangeAroundTick` — puts its midpoint on the spacing grid next to the pool tick, which on
// spacing 60 misses a 10 bps bound by up to 20 ticks even when pool and reference agree. An operator's
// band is now this builder's, at that width.
describe("defaultRecenterRange — an operator's allocate band", () => {
  const midpoint = (r: { lower: number; upper: number }) => (r.lower + r.upper) / 2;

  it("stays within 10 bps of the reference on spacing 60, where the pool band does not", () => {
    const spacing = 60;
    let poolBandMisses = 0;
    for (let ref = -spacing; ref <= spacing; ref++) {
      const r = defaultRecenterRange(ref, 0, 200 * spacing, spacing, ref);
      expect(Math.abs(midpoint(r) - ref)).toBeLessThanOrEqual(15);
      expect(Math.abs(r.upper - r.lower - 200 * spacing)).toBeLessThanOrEqual(spacing);
      const band = rangeAroundTick(spacing, ref);
      if (Math.abs((band.tickLower + band.tickUpper) / 2 - ref) > 10) poolBandMisses++;
    }
    expect(poolBandMisses).toBeGreaterThan(0);
  });

  it("is the pool band exactly when there is no reference", () => {
    for (const tick of [-1234, -30, 0, 29, 30, 31, 9999]) {
      const r = defaultRecenterRange(tick, 0, 200 * 60, 60);
      expect({ tickLower: r.lower, tickUpper: r.upper }).toEqual(rangeAroundTick(60, tick));
    }
  });
});
