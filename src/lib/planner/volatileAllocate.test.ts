import { describe, it, expect } from "vitest";
import { planVolatileAllocLeg, saltForRange, estimateSwapOut, rangeMatchesPosition } from "./volatileAllocate";
import { poolIdOf } from "./allocate";
import type { PoolKey, PositionView } from "@/lib/types";

const ZERO = "0x0000000000000000000000000000000000000000" as const;
const A = "0xaaaa000000000000000000000000000000000000" as const;
const B = "0xbbbb000000000000000000000000000000000000" as const;
const key: PoolKey = { currency0: A, currency1: B, fee: 3000, tickSpacing: 60, hooks: ZERO };
const Q96 = 1n << 96n;

describe("saltForRange", () => {
  it("is deterministic and range-specific", () => {
    const pid = poolIdOf(key);
    expect(saltForRange(pid, -60, 60)).toBe(saltForRange(pid, -60, 60));
    expect(saltForRange(pid, -60, 60)).not.toBe(saltForRange(pid, -120, 120));
  });
});

describe("estimateSwapOut", () => {
  it("1:1 pool nets the input minus the fee", () => {
    expect(estimateSwapOut(Q96, true, 1_000_000n, 3000)).toBe(997_000n); // 0.3% fee
    expect(estimateSwapOut(Q96, false, 1_000_000n, 3000)).toBe(997_000n);
  });
  it("zero for a non-positive input or price", () => {
    expect(estimateSwapOut(Q96, true, 0n, 3000)).toBe(0n);
    expect(estimateSwapOut(0n, true, 1_000_000n, 3000)).toBe(0n);
  });
});

describe("planVolatileAllocLeg", () => {
  const base = {
    key,
    tickLower: -60,
    tickUpper: 60,
    sqrtPriceX96: Q96,
    amount0Desired: 1_000_000_000n,
    amount1Desired: 1_000_000_000n,
  };

  it("defaults salt to saltForRange and carries the per-call range", () => {
    const leg = planVolatileAllocLeg(base);
    expect(leg.salt).toBe(saltForRange(poolIdOf(key), -60, 60));
    expect(leg.poolId).toBe(poolIdOf(key));
    expect(leg.tickLower).toBe(-60);
    expect(leg.tickUpper).toBe(60);
  });

  it("floors minLiquidity below the estimate and zeroes swap fields with no pre-swap", () => {
    const leg = planVolatileAllocLeg({ ...base, slippageBps: 50 });
    expect(leg.minLiquidity).toBeGreaterThan(0n);
    expect(leg.swapAmountIn).toBe(0n);
    expect(leg.swapPriceLimit).toBe(0n);
    expect(leg.minAmountOut).toBe(0n);
  });

  it("sizes the pre-swap: price limit + minAmountOut from the live price and slippage", () => {
    const leg = planVolatileAllocLeg({ ...base, preSwap: { zeroForOne: true, swapAmountIn: 1_000_000n } });
    expect(leg.swapAmountIn).toBe(1_000_000n);
    expect(leg.swapPriceLimit).toBeGreaterThan(0n);
    expect(leg.minAmountOut).toBeGreaterThan(0n);
    // ≤ the fee-adjusted spot out (slippage haircut applied on top).
    expect(leg.minAmountOut).toBeLessThanOrEqual(estimateSwapOut(Q96, true, 1_000_000n, 3000));
  });

  it("honours an explicit override salt (second position at the same range)", () => {
    const s = ("0x" + "12".repeat(32)) as `0x${string}`;
    expect(planVolatileAllocLeg({ ...base, salt: s }).salt).toBe(s);
  });
});

describe("rangeMatchesPosition", () => {
  const pos = (over: Partial<PositionView> = {}): PositionView => ({
    salt: ("0x" + "01".repeat(32)) as `0x${string}`,
    key,
    tickLower: -60,
    tickUpper: 60,
    liquidity: 1n,
    openedAt: 0n,
    sqrtPriceX96: Q96,
    amount0: 0n,
    amount1: 0n,
    fees0: 0n,
    fees1: 0n,
    ...over,
  });
  it("true only for the same pool + range (RangeMismatch guard)", () => {
    const pid = poolIdOf(key);
    expect(rangeMatchesPosition(pos(), pid, -60, 60)).toBe(true);
    expect(rangeMatchesPosition(pos(), pid, -120, 120)).toBe(false);
    expect(rangeMatchesPosition(pos({ tickUpper: 120 }), pid, -60, 60)).toBe(false);
  });
});
