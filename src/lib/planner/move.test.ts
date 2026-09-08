import { describe, expect, it } from "vitest";
import type { Address, Hex } from "viem";
import type { PoolKey } from "@/lib/types";
import { moveDestinations, planMove, type MoveSource } from "./move";
import { getSqrtRatioAtTick } from "./allocate";
import { estimateSwapOut } from "./volatileAllocate";

const KEY: PoolKey = {
  currency0: "0xaf88d065e77c8cc2239327c5edb3a432268e5831" as Address,
  currency1: "0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9" as Address,
  fee: 500,
  tickSpacing: 60,
  hooks: "0x0000000000000000000000000000000000000000" as Address,
};

const SALT = ("0x" + "8c".repeat(32)) as Hex;
const AT_PARITY = getSqrtRatioAtTick(0);

const source = (over: Partial<MoveSource> = {}): MoveSource => ({
  salt: SALT,
  liquidity: 1_000_000n,
  amount0: 1_000_000n,
  amount1: 1_000_000n,
  ...over,
});

describe("planMove", () => {
  it("moves the whole position by default and keeps the source salt", () => {
    const p = planMove(source(), { key: KEY, tickLower: -60, tickUpper: 60, sqrtPriceX96: AT_PARITY });
    expect(p.fromSalt).toBe(SALT);
    expect(p.liquidity).toBe(1_000_000n);
    expect(p.add.tickLower).toBe(-60);
    expect(p.add.tickUpper).toBe(60);
  });

  // Declaring more than the manager ends up holding makes the add owe more than it can settle and the
  // whole unlock reverts. Declaring less leaves idle, which the next allocate picks up. The planner is
  // therefore deliberately short, and that has to stay true or the operation becomes flaky.
  it("declares less than the position frees, never more", () => {
    const p = planMove(source(), { key: KEY, tickLower: -60, tickUpper: 60, sqrtPriceX96: AT_PARITY });
    expect(p.add.amount0Desired).toBeLessThan(1_000_000n);
    expect(p.add.amount1Desired).toBeLessThan(1_000_000n);
    // Short by basis points, not by a meaningful slice of the position.
    expect(p.add.amount0Desired).toBeGreaterThan(990_000n);
  });

  it("frees a proportional slice on a partial move", () => {
    const p = planMove(source(), { key: KEY, tickLower: -60, tickUpper: 60, sqrtPriceX96: AT_PARITY }, { liquidity: 250_000n });
    expect(p.liquidity).toBe(250_000n);
    // A quarter of each side, shaded — comfortably a quarter, comfortably under it.
    expect(p.add.amount0Desired).toBeLessThan(250_000n);
    expect(p.add.amount0Desired).toBeGreaterThan(240_000n);
  });

  // The subtle one. `_allocateLegV` takes amount*Desired at face value, so leaving them at the
  // pre-swap figures declares the sold side twice: once as itself, once as what it turned into.
  it("declares what is held AFTER the pre-swap, not before it", () => {
    const swapAmountIn = 100_000n;
    const p = planMove(
      source(),
      { key: KEY, tickLower: -60, tickUpper: 60, sqrtPriceX96: AT_PARITY },
      { preSwap: { zeroForOne: true, swapAmountIn } },
    );
    const out = estimateSwapOut(AT_PARITY, true, swapAmountIn, KEY.fee);
    // token0 went down by exactly the input; token1 went up by roughly the output.
    expect(p.add.amount0Desired).toBeLessThan(900_000n);
    expect(p.add.amount1Desired).toBeGreaterThan(1_000_000n - 1n);
    expect(p.add.amount1Desired).toBeLessThanOrEqual(1_000_000n + out);
    expect(p.add.swapAmountIn).toBe(swapAmountIn);
    expect(p.add.zeroForOne).toBe(true);
    // A pre-swap always carries its own floor; without one the operator's swap has no slippage bound.
    expect(p.add.minAmountOut).toBeGreaterThan(0n);
    expect(p.add.swapPriceLimit).toBeGreaterThan(0n);
  });

  it("refuses a swap larger than the side it is selling", () => {
    expect(() =>
      planMove(
        source({ amount0: 10n }),
        { key: KEY, tickLower: -60, tickUpper: 60, sqrtPriceX96: AT_PARITY },
        { preSwap: { zeroForOne: true, swapAmountIn: 500_000n } },
      ),
    ).toThrow(/larger than the position frees/);
  });

  it("refuses to move more than the position holds, or nothing at all", () => {
    const dest = { key: KEY, tickLower: -60, tickUpper: 60, sqrtPriceX96: AT_PARITY };
    expect(() => planMove(source(), dest, { liquidity: 2_000_000n })).toThrow(/cannot move/);
    expect(() => planMove(source(), dest, { liquidity: 0n })).toThrow(/must be positive/);
  });

  // Balancing has to be priced against the pool the swap runs in — the destination. Pricing it against
  // the source would balance for the range being left behind.
  it("auto-balances toward the destination range", () => {
    const p = planMove(
      source({ amount0: 2_000_000n, amount1: 0n }),
      // A range entirely above the live price wants token0 only... whereas one entirely below wants
      // token1, so an all-token0 position must sell into it.
      { key: KEY, tickLower: -6000, tickUpper: -3000, sqrtPriceX96: AT_PARITY },
      { autoBalance: true },
    );
    expect(p.add.swapAmountIn).toBeGreaterThan(0n);
    expect(p.add.zeroForOne).toBe(true);
  });
});

describe("moveDestinations", () => {
  const key = (fee: number): PoolKey => ({
    currency0: "0x1111111111111111111111111111111111111111",
    currency1: "0x2222222222222222222222222222222222222222",
    fee,
    tickSpacing: 60,
    hooks: "0x0000000000000000000000000000000000000000",
  });
  // Stand-in for poolIdOf: the identity that matters here is "same key, same id".
  const id = (k: PoolKey) => `${k.currency0}-${k.currency1}-${k.fee}`.toUpperCase();

  const pools = [
    { key: key(500), sqrtPriceX96: 1n },
    { key: key(3000), sqrtPriceX96: 2n },
    { key: key(10_000) }, // configured, but its price was never read
  ];

  it("excludes the pool the position is already in", () => {
    expect(moveDestinations(pools, key(500), id).map((p) => p.key.fee)).toEqual([3000]);
  });

  // A destination with no live price cannot be sized against — the planner has nothing to compute the
  // add from — so it is left out rather than offered and rejected on submit.
  it("excludes a pool whose price could not be read", () => {
    expect(moveDestinations(pools, key(500), id).some((p) => p.key.fee === 10_000)).toBe(false);
  });

  it("matches ids case-insensitively, so a checksummed key is still the same pool", () => {
    const upper = { ...key(500), currency0: key(500).currency0.toUpperCase() as `0x${string}` };
    expect(moveDestinations(pools, upper, (k) => id(k).toLowerCase()).map((p) => p.key.fee)).toEqual([3000]);
  });

  it("is empty when the manager has only the pool the position sits in", () => {
    expect(moveDestinations([pools[0]], key(500), id)).toEqual([]);
  });

  it("treats an absent pool list as no destinations rather than throwing", () => {
    expect(moveDestinations(undefined, key(500), id)).toEqual([]);
  });
});
