import { describe, it, expect } from "vitest";
import { planRecenter } from "./recenter";
import { estimateSwapOut } from "./volatileAllocate";
import type { PoolKey, PositionView } from "@/lib/types";

const ZERO = "0x0000000000000000000000000000000000000000" as const;
const A = "0xaaaa000000000000000000000000000000000000" as const;
const B = "0xbbbb000000000000000000000000000000000000" as const;
const key: PoolKey = { currency0: A, currency1: B, fee: 3000, tickSpacing: 60, hooks: ZERO };
const Q96 = 1n << 96n;
const SALT = ("0x" + "07".repeat(32)) as `0x${string}`;

const pos = (over: Partial<PositionView> = {}): PositionView => ({
  salt: SALT,
  key,
  tickLower: -60,
  tickUpper: 60,
  liquidity: 1_000_000n,
  openedAt: 0n,
  sqrtPriceX96: Q96,
  amount0: 1_000_000_000n,
  amount1: 1_000_000_000n,
  fees0: 0n,
  fees1: 0n,
  ...over,
});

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
