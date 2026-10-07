import { describe, it, expect } from "vitest";
import { positionView } from "@/test/fixtures";
import { planRecenter, recenterPreSwap } from "./recenter";
import { getAmountsForLiquidity, getLiquidityForAmounts, getSqrtRatioAtTick, sqrtPriceAfterSwap } from "./allocate";
import { marginalPriceMoveBps, minLiquidityForPriceBand, shiftSqrtPrice, swapPriceLimit } from "./priceBand";
import { MAX_TOLERANCE_BPS, clampToleranceBps } from "./constants";
import type { PoolKey, PositionView } from "@/lib/types";

const ZERO = "0x0000000000000000000000000000000000000000" as const;
const A = "0xaaaa000000000000000000000000000000000000" as const;
const B = "0xbbbb000000000000000000000000000000000000" as const;
const key: PoolKey = { currency0: A, currency1: B, fee: 3000, tickSpacing: 60, hooks: ZERO };
const Q96 = 1n << 96n;
const sqrt = getSqrtRatioAtTick;
const L = 10n ** 18n;

// A position whose amounts are what its range and L hold at its price, as the lens reports them.
const pos = (over: Pick<PositionView, "tickLower" | "tickUpper" | "sqrtPriceX96">): PositionView => {
  const base = positionView({ key, liquidity: L, ...over });
  return { ...base, ...getAmountsForLiquidity(base.sqrtPriceX96, sqrt(base.tickLower), sqrt(base.tickUpper), L) };
};

// VolatileLPManager._handleRecenter: remove at the price of the moment, optional swap (inside one tick,
// at the pool's L), re-add the deltas at the price the swap left. Undefined when the transaction would
// revert for another reason first (the swap's own limit or minAmountOut) — the floor is not what stops
// it then.
function mined(position: PositionView, p: ReturnType<typeof planRecenter>, at: bigint, poolLiquidity = 0n): bigint | undefined {
  let { amount0, amount1 } = getAmountsForLiquidity(at, sqrt(position.tickLower), sqrt(position.tickUpper), position.liquidity);
  let post = at;
  if (p.swapAmountIn > 0n) {
    const net = (p.swapAmountIn * BigInt(1_000_000 - key.fee)) / 1_000_000n;
    post = sqrtPriceAfterSwap(at, poolLiquidity, p.zeroForOne, net);
    if (p.zeroForOne ? post < p.swapPriceLimit : post > p.swapPriceLimit) return undefined;
    const out = p.zeroForOne ? (poolLiquidity * (at - post)) / Q96 : (poolLiquidity * Q96 * (post - at)) / post / at;
    if (out < p.minAmountOut) return undefined;
    if (p.zeroForOne) [amount0, amount1] = [amount0 - p.swapAmountIn, amount1 + out];
    else [amount0, amount1] = [amount0 + out, amount1 - p.swapAmountIn];
  }
  return getLiquidityForAmounts(post, sqrt(p.newTickLower), sqrt(p.newTickUpper), amount0, amount1);
}

// The audit's R2, recenter half. The floor used to be "today's amounts at today's price × (1 − slippage)":
// without a swap it reverted on one or two ticks of drift, because the freed amounts move with the price
// as well as the new range's L; with a swap it came from the amounts before it, which for a one-sided
// position is min(L0, 0) = 0 — no floor. These run the contract's order of events at prices across the
// tolerance and check that what it would mint clears the floor.
describe("planRecenter — the floor holds across the price tolerance (task_140)", () => {
  // [old lower, old upper, price tick, new lower, new upper] — the audit's reverting geometries; the
  // fourth one, at the old range's edge, has a test of its own below.
  const cases = [
    [-200, 200, 0, -400, 400],
    [-600, 600, 0, -1200, 1200],
    [0, 2000, 1500, 500, 2500],
  ] as const;

  it("at the old range's edge, narrows the tolerance rather than dropping the floor to zero", () => {
    // Ten ticks under the top of [0, 2000]: 10 bps up and the position frees only token1, which the new
    // range around the price cannot mint from — so a 50 bps band has no floor above 0 to offer. The
    // planner keeps a guard instead, and it still clears the moves the recenter can survive.
    const position = pos({ tickLower: 0, tickUpper: 2000, sqrtPriceX96: sqrt(1990) });
    const p = planRecenter(position, 1000, 3000, { slippageBps: 50 });
    expect(p.minLiquidity).toBeGreaterThan(0n);
    for (const bps of [-50, -25, -5, 0, 5]) {
      expect(mined(position, p, shiftSqrtPrice(sqrt(1990), bps))!).toBeGreaterThanOrEqual(p.minLiquidity);
    }
    // The audit measured the old floor reverting on +1 bps here.
    const est = getLiquidityForAmounts(sqrt(1990), sqrt(1000), sqrt(3000), position.amount0, position.amount1);
    expect(mined(position, p, shiftSqrtPrice(sqrt(1990), 1))!).toBeLessThan((est * 9_950n) / 10_000n);
  });

  it("without a swap, survives every move within the tolerance on each geometry that reverted", () => {
    for (const [ol, ou, at, nl, nu] of cases) {
      const position = pos({ tickLower: ol, tickUpper: ou, sqrtPriceX96: sqrt(at) });
      for (const slip of [10, 50, 100]) {
        const p = planRecenter(position, nl, nu, { slippageBps: slip });
        expect(p.minLiquidity).toBeGreaterThan(0n);
        for (const bps of [-slip, -slip / 2, -slip / 5, 0, slip / 5, slip / 2, slip]) {
          expect(mined(position, p, shiftSqrtPrice(sqrt(at), bps))!).toBeGreaterThanOrEqual(p.minLiquidity);
        }
      }
    }
  });

  it("the old floor sat above what two ticks of drift mint — the revert", () => {
    const position = pos({ tickLower: -200, tickUpper: 200, sqrtPriceX96: sqrt(0) });
    const p = planRecenter(position, -400, 400, { slippageBps: 50 });
    const est = getLiquidityForAmounts(sqrt(0), sqrt(-400), sqrt(400), position.amount0, position.amount1);
    const old = (est * 9_950n) / 10_000n;
    expect(mined(position, p, sqrt(2))!).toBeLessThan(old);
    expect(mined(position, p, sqrt(2))!).toBeGreaterThanOrEqual(p.minLiquidity);
  });

  it("a one-sided position with a balancing swap gets a real floor, and clears it", () => {
    // Price above the old range: the position is all token1, and the new range around the price wants
    // both. The floor used to be min(L0, 0) = 0.
    const position = pos({ tickLower: -1200, tickUpper: -600, sqrtPriceX96: sqrt(0) });
    expect(position.amount0).toBe(0n);
    for (const poolLiquidity of [10n ** 21n, 10n ** 19n]) {
      for (const slip of [50, 100]) {
        const swap = recenterPreSwap(position, -600, 600, { poolLiquidity, priceLimitBps: slip })!;
        expect(swap.zeroForOne).toBe(false);
        const p = planRecenter(position, -600, 600, { slippageBps: slip, preSwap: swap, poolLiquidity });
        expect(p.minLiquidity).toBeGreaterThan(0n);
        let checked = 0;
        for (const bps of [-slip, -slip / 2, 0, slip / 2, slip]) {
          const l = mined(position, p, shiftSqrtPrice(sqrt(0), bps), poolLiquidity);
          if (l === undefined) continue;
          checked++;
          expect(l).toBeGreaterThanOrEqual(p.minLiquidity);
        }
        expect(checked).toBeGreaterThan(0);
      }
    }
  });

  it("with a swap and no liquidity read, aims the floor at the swap's own limit", () => {
    const position = pos({ tickLower: -1200, tickUpper: -600, sqrtPriceX96: sqrt(0) });
    const swap = recenterPreSwap(position, -600, 600, { priceLimitBps: 50 })!;
    const blind = planRecenter(position, -600, 600, { preSwap: swap });
    const aimed = planRecenter(position, -600, 600, { preSwap: swap, poolLiquidity: 10n ** 21n });
    // The limit is as far as a successful swap can go, so the blind floor is the lower of the two.
    expect(blind.minLiquidity).toBeGreaterThan(0n);
    expect(blind.minLiquidity).toBeLessThanOrEqual(aimed.minLiquidity);
  });
});

// The audit's M2: the swap limit scales √P, so it lets the PRICE move about twice the figure.
describe("marginalPriceMoveBps", () => {
  it("is the price move a swapPriceLimit of the same figure allows", () => {
    for (const s of [10, 50, 100]) {
      const up = swapPriceLimit(Q96, false, s);
      const priceMoveBps = (Number(up) / Number(Q96)) ** 2 * 10_000 - 10_000;
      // (1 + s)² = 1 + 2s + s²: the doubling is exact up to the square term.
      expect(Math.abs(priceMoveBps - marginalPriceMoveBps(s))).toBeLessThanOrEqual((s * s) / 10_000 + 1e-6);
    }
  });
});

// task_154: a tolerance past 10 000 bps reaches below a zero price; √ of it was NaN and `BigInt` threw
// in the modal's render, taking the whole manager route down.
describe("a tolerance past a 100 % price move", () => {
  it("shiftSqrtPrice stops at a hundredth of the price instead of throwing", () => {
    expect(shiftSqrtPrice(Q96, -15_000)).toBe(shiftSqrtPrice(Q96, -9_999));
    expect(shiftSqrtPrice(Q96, -15_000)).toBeGreaterThan(0n);
    expect(shiftSqrtPrice(Q96, Number.NaN)).toBe(Q96);
  });

  it("minLiquidityForPriceBand and planRecenter take 15 000 bps", () => {
    const est = (sq: bigint) => getLiquidityForAmounts(sq, sqrt(-600), sqrt(600), 10n ** 18n, 10n ** 18n);
    expect(() => minLiquidityForPriceBand(est, [Q96], 10_001)).not.toThrow();
    expect(minLiquidityForPriceBand(est, [Q96], 15_000)).toBeGreaterThanOrEqual(0n);
    const position = pos({ tickLower: -200, tickUpper: 200, sqrtPriceX96: Q96 });
    expect(() => planRecenter(position, -400, 400, { slippageBps: 15_000 })).not.toThrow();
  });
});

describe("clampToleranceBps", () => {
  it("holds a typed figure to [0, MAX_TOLERANCE_BPS]", () => {
    expect(clampToleranceBps(50)).toBe(50);
    expect(clampToleranceBps(15_000)).toBe(MAX_TOLERANCE_BPS);
    // A negative figure put the Volatile swap limit on the wrong side of the price.
    expect(clampToleranceBps(-50)).toBe(0);
    expect(clampToleranceBps(Number("abc"))).toBe(0);
  });

  // task_161: the planners turn this into a BigInt in render; 12.5 threw there.
  it("returns a whole number of bps", () => {
    expect(clampToleranceBps(12.5)).toBe(13);
    expect(clampToleranceBps(0.5)).toBe(1);
    expect(clampToleranceBps(0.4)).toBe(0);
    expect(Number.isInteger(clampToleranceBps(999.7))).toBe(true);
  });

  it("lets planRecenter take a fractional figure on a pre-swap without throwing", () => {
    const position = pos({ tickLower: -200, tickUpper: 200, sqrtPriceX96: Q96 });
    const preSwap = { zeroForOne: true, swapAmountIn: 1_000_000n };
    expect(() => planRecenter(position, -400, 400, { slippageBps: 12.5, preSwap })).not.toThrow();
  });
});
