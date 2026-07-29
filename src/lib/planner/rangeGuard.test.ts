import { describe, expect, it } from "vitest";
import type { Hex } from "viem";
import { isTickOutsideRange, positionRanges } from "./rangeGuard";
import type { PositionView, PoolKey } from "@/lib/types";

const KEY: PoolKey = {
  currency0: "0x078D782b760474a361dDA0AF3839290b0EF57AD6",
  currency1: "0x9151434b16b9763660705744891fA906F660EcC5",
  fee: 100,
  tickSpacing: 1,
  hooks: "0x0000000000000000000000000000000000000000",
};

function position(p: { salt: Hex; tickLower: number; tickUpper: number; liquidity: bigint }): PositionView {
  return {
    salt: p.salt,
    key: KEY,
    tickLower: p.tickLower,
    tickUpper: p.tickUpper,
    liquidity: p.liquidity,
    openedAt: 0n,
    sqrtPriceX96: 0n,
    amount0: 0n,
    amount1: 0n,
    fees0: 0n,
    fees1: 0n,
  };
}

const SALT = ("0x" + "ab".repeat(32)) as Hex;

describe("isTickOutsideRange", () => {
  const range = { lower: -89, upper: 111 };

  it("says nothing when the range is unknown", () => {
    // The whole point. The previous implementation substituted 0/0 for "unknown", which reduced the
    // test to "tick != 0" and disabled every healthy stable pool not sitting exactly on par — the
    // live case was a USDC/USDT0 manager at tick 11 whose position range was [-89, 111].
    expect(isTickOutsideRange(11, undefined)).toBe(false);
    expect(isTickOutsideRange(-276318, undefined)).toBe(false);
  });

  it("says nothing when the price is unknown", () => {
    expect(isTickOutsideRange(undefined, range)).toBe(false);
  });

  it("is false for a tick inside a known range", () => {
    expect(isTickOutsideRange(11, range)).toBe(false);
    expect(isTickOutsideRange(10, { lower: -90, upper: 110 })).toBe(false);
  });

  it("is true for a tick outside a known range", () => {
    expect(isTickOutsideRange(-90, range)).toBe(true);
    expect(isTickOutsideRange(5000, range)).toBe(true);
  });

  it("treats the range as half-open, [lower, upper)", () => {
    // Matches Uniswap's own convention and `inRange` in lib/format.ts: at tickUpper the position is
    // entirely one token, so it cannot take a two-sided deposit either.
    expect(isTickOutsideRange(range.lower, range)).toBe(false);
    expect(isTickOutsideRange(range.upper, range)).toBe(true);
    expect(isTickOutsideRange(range.upper - 1, range)).toBe(false);
  });

  it("handles a cross-decimal range far from zero", () => {
    // DAI(18)/USDT(6) trades 1:1 around tick -276324, so a correct range there is deeply negative.
    const dai = { lower: -276418, upper: -276218 };
    expect(isTickOutsideRange(-276318, dai)).toBe(false);
    expect(isTickOutsideRange(0, dai)).toBe(true);
  });
});

describe("positionRanges", () => {
  it("returns nothing without positions", () => {
    expect(positionRanges(undefined).size).toBe(0);
    expect(positionRanges([]).size).toBe(0);
  });

  it("keys the real ticks by lower-cased salt", () => {
    const m = positionRanges([position({ salt: SALT, tickLower: -89, tickUpper: 111, liquidity: 5n })]);
    expect(m.get(SALT.toLowerCase())).toEqual({ lower: -89, upper: 111 });
  });

  it("ignores positions with no liquidity", () => {
    // A closed position says nothing about the range the next one would open at, and the manager's
    // own positionOf returns an empty struct at zero liquidity — which would arrive here as 0/0.
    const m = positionRanges([position({ salt: SALT, tickLower: 0, tickUpper: 0, liquidity: 0n })]);
    expect(m.size).toBe(0);
  });

  it("feeds the guard: a live position's range is what judges the tick", () => {
    const m = positionRanges([position({ salt: SALT, tickLower: -89, tickUpper: 111, liquidity: 5n })]);
    expect(isTickOutsideRange(11, m.get(SALT.toLowerCase()))).toBe(false);
    expect(isTickOutsideRange(999, m.get(SALT.toLowerCase()))).toBe(true);
  });
});
