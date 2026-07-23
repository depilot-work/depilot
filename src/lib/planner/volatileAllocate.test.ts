import { describe, it, expect } from "vitest";
import { parseUnits } from "viem";
import {
  planVolatileAllocLeg,
  saltForRange,
  estimateSwapOut,
  rangeMatchesPosition,
  buildVolatileAllocRow,
} from "./volatileAllocate";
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

describe("buildVolatileAllocRow (single-USD sizing + balancing pre-swap)", () => {
  // ETH(18, $2500) / USDC(6, $1) pool.
  const ethUsdc: PoolKey = { currency0: A, currency1: B, fee: 500, tickSpacing: 10, hooks: ZERO };
  const rowBase = {
    key: ethUsdc,
    tickLower: -100,
    tickUpper: 100,
    sqrtPriceX96: Q96,
    usd: 1000,
    dec0: 18,
    dec1: 6,
    sym0: "ETH",
    sym1: "USDC",
    price0: 2500,
    price1: 1,
  };

  it("returns null without a USD amount or a price", () => {
    expect(buildVolatileAllocRow({ ...rowBase, usd: 0, idle0: 0n, idle1: 0n })).toBeNull();
    expect(buildVolatileAllocRow({ ...rowBase, price0: undefined, idle0: 10n ** 18n, idle1: 0n })).toBeNull();
  });

  it("no pre-swap when both sides are already funded", () => {
    const r = buildVolatileAllocRow({ ...rowBase, idle0: 10n ** 18n, idle1: 2_000_000_000n });
    expect(r).not.toBeNull();
    expect(r!.swapUsd).toBe(0);
    expect(r!.leg.swapAmountIn).toBe(0n);
  });

  it("single-sided token0 (ETH only) → swaps token0 → token1", () => {
    // need0 = (500/2500) ETH = 0.2e18; needs idle0 >= 2*need0 = 0.4e18
    const r = buildVolatileAllocRow({ ...rowBase, idle0: 10n ** 18n, idle1: 0n });
    expect(r).not.toBeNull();
    expect(r!.leg.zeroForOne).toBe(true);
    expect(r!.swapShort).toBe("USDC");
    expect(r!.leg.swapAmountIn).toBe(200_000_000_000_000_000n); // 0.2 ETH
    expect(r!.used1).toBe(0n); // token1 LP side is funded by the swap output, not idle
    expect(r!.used0).toBe(r!.leg.swapAmountIn + r!.lp0); // token0 pays the swap + its LP side
  });

  it("single-sided token1 (USDC only) → swaps token1 → token0", () => {
    // need1 = 500 USDC = 5e8; needs idle1 >= 2*need1 = 1e9
    const r = buildVolatileAllocRow({ ...rowBase, idle0: 0n, idle1: 2_000_000_000n });
    expect(r).not.toBeNull();
    expect(r!.leg.zeroForOne).toBe(false);
    expect(r!.swapShort).toBe("ETH");
    expect(r!.leg.swapAmountIn).toBe(500_000_000n); // 500 USDC
    expect(r!.leg.minAmountOut).toBeGreaterThan(0n); // swap is protected
  });

  // Regression: MIXED idle (both sides funded but imbalanced) at MAX. Previously neither pure
  // swap-branch fired, so it LP'd both sides and over-drew the smaller side → "exceeds idle".
  it("mixed idle at MAX rebalances instead of over-drawing a side", () => {
    // $2500 total: mostly USDC ($2000) + a little ETH ($500 = 0.2 ETH). MAX deploys ~all of it.
    const idle0 = parseUnits("0.2", 18); // $500 of ETH
    const idle1 = 2_000_000_000n; // $2000 USDC
    const r = buildVolatileAllocRow({ ...rowBase, usd: 2500, idle0, idle1 })!;
    expect(r.swapUsd).toBeGreaterThan(0); // it rebalances
    expect(r.used0 <= idle0).toBe(true); // ETH side never over-drawn
    expect(r.used1 <= idle1).toBe(true); // USDC side never over-drawn
  });

  it("mixed idle, ETH-heavy, at MAX", () => {
    const idle0 = parseUnits("0.9", 18); // $2250 of ETH
    const idle1 = 250_000_000n; // $250 USDC → total $2500
    const r = buildVolatileAllocRow({ ...rowBase, usd: 2500, idle0, idle1 })!;
    expect(r.swapUsd).toBeGreaterThan(0);
    expect(r.used0 <= idle0).toBe(true);
    expect(r.used1 <= idle1).toBe(true);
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
