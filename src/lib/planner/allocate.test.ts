import { describe, it, expect } from "vitest";
import {
  poolIdOf,
  getSqrtRatioAtTick,
  getLiquidityForAmounts,
  estimateLiquidity,
  swapPriceLimit,
  planAllocLeg,
  planReinvestLeg,
  type PlanInput,
} from "./allocate";
import { shiftSqrtPrice } from "./priceBand";
import { DEFAULT_STABLE_FLOOR_BPS } from "./constants";
import type { PoolKey, PositionView } from "@/lib/types";

const Q96 = 1n << 96n;
const ZERO = "0x0000000000000000000000000000000000000000" as const;

// Mainnet stable pools (fee=100, tickSpacing=1, hooks=0), currencies address-sorted.
const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" as const;
const USDT = "0xdAC17F958D2ee523a2206206994597C13D831ec7" as const;
const DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F" as const;
const key = (c0: `0x${string}`, c1: `0x${string}`): PoolKey => ({
  currency0: c0,
  currency1: c1,
  fee: 100,
  tickSpacing: 1,
  hooks: ZERO,
});

describe("poolIdOf — must equal V4 key.toId() (golden, on-chain values)", () => {
  it.each([
    [key(USDC, USDT), "0xe018f09af38956affdfeab72c2cefbcd4e6fee44d09df7525ec9dba3e51356a5"],
    [key(DAI, USDC), "0xd967702f17f83d907b36e66c9a62eb50ac327432c581d5b273a76519692434be"],
    [key(DAI, USDT), "0xc7431eb2b6b8984312d76ff4cf860a3dc69b8fe9dc8360939879ec033cd535fd"],
  ])("matches golden poolId", (k, expected) => {
    expect(poolIdOf(k)).toBe(expected);
  });

  it("is deterministic and 32 bytes", () => {
    const id = poolIdOf(key(USDC, USDT));
    expect(id).toBe(poolIdOf(key(USDC, USDT)));
    expect(id).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it("is sensitive to every field (fee, tickSpacing, hooks, ordering)", () => {
    const base = poolIdOf(key(USDC, USDT));
    expect(poolIdOf({ ...key(USDC, USDT), fee: 500 })).not.toBe(base);
    expect(poolIdOf({ ...key(USDC, USDT), tickSpacing: 10 })).not.toBe(base);
    expect(poolIdOf({ ...key(USDC, USDT), hooks: USDC })).not.toBe(base);
    expect(poolIdOf(key(USDT, USDC))).not.toBe(base); // unsorted ⇒ different id
  });
});

describe("getSqrtRatioAtTick — TickMath port", () => {
  it("tick 0 → 2^96", () => {
    expect(getSqrtRatioAtTick(0)).toBe(Q96);
  });

  it("is monotonically increasing in tick", () => {
    expect(getSqrtRatioAtTick(-100)).toBeLessThan(getSqrtRatioAtTick(0));
    expect(getSqrtRatioAtTick(0)).toBeLessThan(getSqrtRatioAtTick(100));
    expect(getSqrtRatioAtTick(100)).toBeLessThan(getSqrtRatioAtTick(887_000));
  });

  it("+t and -t bracket the 1:1 ratio", () => {
    expect(getSqrtRatioAtTick(-50)).toBeLessThan(Q96);
    expect(getSqrtRatioAtTick(50)).toBeGreaterThan(Q96);
  });
});

describe("getLiquidityForAmounts — LiquidityAmounts port", () => {
  const sqrtA = getSqrtRatioAtTick(-10);
  const sqrtB = getSqrtRatioAtTick(10);
  const sqrtP = getSqrtRatioAtTick(0); // in range

  it("zero amounts → zero liquidity", () => {
    expect(getLiquidityForAmounts(sqrtP, sqrtA, sqrtB, 0n, 0n)).toBe(0n);
  });

  it("in-range price binds to the scarcer side (min of l0,l1)", () => {
    const big0 = getLiquidityForAmounts(sqrtP, sqrtA, sqrtB, 1_000_000n, 1n);
    const big1 = getLiquidityForAmounts(sqrtP, sqrtA, sqrtB, 1n, 1_000_000n);
    const balanced = getLiquidityForAmounts(sqrtP, sqrtA, sqrtB, 1_000_000n, 1_000_000n);
    // With a tiny opposite side, liquidity is throttled below the balanced case.
    expect(big0).toBeLessThan(balanced);
    expect(big1).toBeLessThan(balanced);
  });

  it("price below range uses amount0 only; above range uses amount1 only", () => {
    const below = getLiquidityForAmounts(sqrtA - 1n, sqrtA, sqrtB, 1_000_000n, 0n);
    const above = getLiquidityForAmounts(sqrtB + 1n, sqrtA, sqrtB, 0n, 1_000_000n);
    expect(below).toBeGreaterThan(0n);
    expect(above).toBeGreaterThan(0n);
  });

  it("handles swapped (unsorted) bounds", () => {
    expect(getLiquidityForAmounts(sqrtP, sqrtB, sqrtA, 1_000n, 1_000n)).toBe(
      getLiquidityForAmounts(sqrtP, sqrtA, sqrtB, 1_000n, 1_000n),
    );
  });
});

describe("swapPriceLimit", () => {
  const sqrtP = getSqrtRatioAtTick(0);
  it("zeroForOne ⇒ lower bound (price pushed down)", () => {
    expect(swapPriceLimit(sqrtP, true, 50)).toBe((sqrtP * 9_950n) / 10_000n);
    expect(swapPriceLimit(sqrtP, true, 50)).toBeLessThan(sqrtP);
  });
  it("oneForZero ⇒ upper bound (price pushed up)", () => {
    expect(swapPriceLimit(sqrtP, false, 50)).toBe((sqrtP * 10_050n) / 10_000n);
    expect(swapPriceLimit(sqrtP, false, 50)).toBeGreaterThan(sqrtP);
  });
});

describe("planAllocLeg", () => {
  const input: PlanInput = {
    key: key(USDC, USDT),
    tickLower: -10,
    tickUpper: 10,
    sqrtPriceX96: getSqrtRatioAtTick(0),
    amount0Desired: 1_000_000n,
    amount1Desired: 1_000_000n,
  };

  // These two used to pin "est × (1 − slippage)" — the floor the audit's R2 showed reverting on one tick
  // of drift — and then "± 50 bps of price", the swap figure, which let an owner's add through 50 bps
  // off spot (review of task_140). The band is now its own, DEFAULT_STABLE_FLOOR_BPS.
  it("minLiquidity = L at the live price ± DEFAULT_STABLE_FLOOR_BPS of price by default, less 1 bp of rounding", () => {
    const leg = planAllocLeg(input);
    const edges = [-DEFAULT_STABLE_FLOOR_BPS, DEFAULT_STABLE_FLOOR_BPS].map((bps) =>
      estimateLiquidity({ ...input, sqrtPriceX96: shiftSqrtPrice(input.sqrtPriceX96, bps) }),
    );
    const worst = edges.reduce((a, b) => (a < b ? a : b));
    expect(leg.minLiquidity).toBe((worst * 9_999n) / 10_000n);
    expect(leg.minLiquidity).toBeLessThan(estimateLiquidity(input));
  });

  it("honours a custom floorBps", () => {
    const wide = { ...input, tickLower: -1000, tickUpper: 1000 };
    const tight = planAllocLeg({ ...wide, floorBps: 10 }).minLiquidity;
    const loose = planAllocLeg({ ...wide, floorBps: 200 }).minLiquidity;
    expect(loose).toBeLessThan(tight);
  });

  // For the owner a Stable add has no oracle gate, so this floor is its only price guard. The review's
  // measurements on ±100 ticks: the old floor held ~99.5 % of the estimate, the 50 bps band 66.5 %.
  it("holds a ±100-tick add close to its estimate: a sandwich gets a few bps, not fifty", () => {
    const hundred = { ...input, tickLower: -100, tickUpper: 100 };
    const est = estimateLiquidity(hundred);
    const floor = planAllocLeg(hundred).minLiquidity;
    expect(floor * 100n).toBeGreaterThan(est * 95n);
    // 30 bps off spot mints below the floor — the add reverts rather than fills at a pushed price.
    const pushed = estimateLiquidity({ ...hundred, sqrtPriceX96: shiftSqrtPrice(hundred.sqrtPriceX96, 30) });
    expect(pushed).toBeLessThan(floor);
  });

  it("carries no floor when the range is unknown, and still encodes the deposit", () => {
    // A stable manager does not expose the range it holds its position at, so there is nothing to
    // size a floor against. The leg must still be valid — just without slippage protection, which
    // the row states explicitly. Previously this same zero arrived by accident, via a fabricated
    // 0/0 range making sqrtA === sqrtB.
    const unknown: PlanInput = { ...input, tickLower: undefined, tickUpper: undefined };
    expect(estimateLiquidity(unknown)).toBe(0n);
    const leg = planAllocLeg(unknown);
    expect(leg.minLiquidity).toBe(0n);
    expect(leg.poolId).toBe(poolIdOf(input.key));
    expect(leg.amount0Desired).toBe(1_000_000n);
    expect(leg.amount1Desired).toBe(1_000_000n);
  });

  it("leaves pre-swap fields zero and sets the correct poolId + desired amounts", () => {
    const leg = planAllocLeg(input);
    expect(leg.zeroForOne).toBe(false);
    expect(leg.swapAmountIn).toBe(0n);
    expect(leg.swapPriceLimit).toBe(0n);
    expect(leg.poolId).toBe(poolIdOf(input.key));
    expect(leg.amount0Desired).toBe(1_000_000n);
    expect(leg.amount1Desired).toBe(1_000_000n);
  });
});

describe("planReinvestLeg", () => {
  const pos: Pick<PositionView, "key" | "tickLower" | "tickUpper" | "sqrtPriceX96" | "fees0" | "fees1"> = {
    key: key(USDC, USDT),
    tickLower: -10,
    tickUpper: 10,
    sqrtPriceX96: getSqrtRatioAtTick(0),
    fees0: 1_000_000n,
    fees1: 1_000_000n,
  };

  it("is a no-pre-swap leg on the position's pool", () => {
    const leg = planReinvestLeg(pos, 1000);
    expect(leg.zeroForOne).toBe(false);
    expect(leg.swapAmountIn).toBe(0n);
    expect(leg.swapPriceLimit).toBe(0n);
    expect(leg.poolId).toBe(poolIdOf(pos.key));
  });

  it("nets the protocol cut out of the desired amounts (10% ⇒ 90% compounded)", () => {
    const leg = planReinvestLeg(pos, 1000);
    expect(leg.amount0Desired).toBe(900_000n);
    expect(leg.amount1Desired).toBe(900_000n);
  });

  it("minLiquidity floor falls as the protocol fee rises (less to compound)", () => {
    const lo = planReinvestLeg(pos, 1000).minLiquidity; // 90% compounded
    const hi = planReinvestLeg(pos, 5000).minLiquidity; // 50% compounded
    expect(hi).toBeLessThan(lo);
  });

  it("minLiquidity floor falls as the price tolerance widens", () => {
    // ±10 ticks is narrower than 50 bps of price, so both tolerances reach past the range and floor at
    // the same one-sided L; a range wider than the band is where the figure shows.
    const wide = { ...pos, tickLower: -1000, tickUpper: 1000 };
    const tight = planReinvestLeg(wide, 1000, 50).minLiquidity;
    const loose = planReinvestLeg(wide, 1000, 200).minLiquidity;
    expect(loose).toBeLessThan(tight);
  });
});

// The audit's R2. A stable band is narrow, so L is levered ~100× on price: "L × (1 − 50 bps)" failed on
// one tick of drift, and every top-up and reinvest into a known range reverted MinLiquidityNotMet on
// routine USDC/USDT noise. The floor now holds for any move within the declared price tolerance.
describe("Stable minLiquidity tolerates slippage of price, not of L (task_140)", () => {
  const liqAt = (sq: bigint, tl: number, tu: number, a0: bigint, a1: bigint) =>
    getLiquidityForAmounts(sq, getSqrtRatioAtTick(tl), getSqrtRatioAtTick(tu), a0, a1);
  const spot = getSqrtRatioAtTick(0);

  it("survives a one-tick move on ±100 ticks — the geometry that reverted", () => {
    const leg = planAllocLeg({ key: key(USDC, USDT), tickLower: -100, tickUpper: 100, sqrtPriceX96: spot, amount0Desired: 1_000_000n, amount1Desired: 1_000_000n });
    for (const tick of [-1, 1]) {
      expect(liqAt(getSqrtRatioAtTick(tick), -100, 100, 1_000_000n, 1_000_000n)).toBeGreaterThanOrEqual(leg.minLiquidity);
    }
    // The old floor sat above what a one-tick move mints — the revert.
    const old = (liqAt(spot, -100, 100, 1_000_000n, 1_000_000n) * 9_950n) / 10_000n;
    expect(liqAt(getSqrtRatioAtTick(1), -100, 100, 1_000_000n, 1_000_000n)).toBeLessThan(old);
  });

  it("holds for stable-sized ranges, off-centre prices and every move within the tolerance", () => {
    for (const [tl, tu, at] of [[-10, 10, 0], [-100, 100, 0], [-100, 100, 80], [-500, 500, -300], [0, 200, 190]] as const) {
      const sq = getSqrtRatioAtTick(at);
      for (const slip of [5, 10, 50, 100]) {
        const leg = planAllocLeg({ key: key(USDC, USDT), tickLower: tl, tickUpper: tu, sqrtPriceX96: sq, amount0Desired: 3_000_000n, amount1Desired: 2_000_000n, floorBps: slip });
        for (const bps of [-slip, -slip / 2, -slip / 5, 0, slip / 5, slip / 2, slip]) {
          expect(liqAt(shiftSqrtPrice(sq, bps), tl, tu, 3_000_000n, 2_000_000n)).toBeGreaterThanOrEqual(leg.minLiquidity);
        }
        expect(leg.minLiquidity).toBeGreaterThan(0n);
      }
    }
  });
});
