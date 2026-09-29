import { describe, expect, it } from "vitest";
import type { Address, Hex } from "viem";
import type { PoolKey } from "@/lib/types";
import { MoveRefused, carriesInto, freedForDestination, moveDestinations, planMove, type MoveSource } from "./move";
import { getLiquidityForAmounts, getSqrtRatioAtTick, sqrtPriceAfterSwap } from "./allocate";
import { estimateSwapOut } from "./volatileAllocate";
import { COMPOSITION_DRIFT_BPS } from "./constants";

const USDC = "0xaf88d065e77c8cc2239327c5edb3a432268e5831" as Address;
const FRAX = "0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9" as Address;
const OTHER = "0xffffffffffffffffffffffffffffffffffffffff" as Address;
const ZERO = "0x0000000000000000000000000000000000000000" as Address;

const KEY: PoolKey = {
  currency0: USDC,
  currency1: FRAX,
  fee: 500,
  tickSpacing: 60,
  hooks: ZERO,
};

// Shares FRAX with KEY, but FRAX is its currency0 — the case a slot-wise copy gets wrong silently.
const SLOT_SHIFTED: PoolKey = { currency0: FRAX, currency1: OTHER, fee: 500, tickSpacing: 60, hooks: ZERO };
// Shares nothing with KEY.
const FOREIGN: PoolKey = {
  currency0: "0x1111111111111111111111111111111111111111" as Address,
  currency1: "0x2222222222222222222222222222222222222222" as Address,
  fee: 500,
  tickSpacing: 60,
  hooks: ZERO,
};

const SALT = ("0x" + "8c".repeat(32)) as Hex;
const AT_PARITY = getSqrtRatioAtTick(0);

const source = (over: Partial<MoveSource> = {}): MoveSource => ({
  salt: SALT,
  key: KEY,
  liquidity: 1_000_000n,
  amount0: 1_000_000n,
  amount1: 1_000_000n,
  ...over,
});

// The freed principal has to cross to the destination by currency address, not by slot. Getting this
// wrong retypes wei of one token as raw units of another and every number downstream stays consistent.
describe("freedForDestination", () => {
  it("passes both sides through unchanged for the same pair at a different fee", () => {
    expect(freedForDestination(KEY, 10n, 20n, { ...KEY, fee: 3000 })).toEqual({
      amount0: 10n,
      amount1: 20n,
      idle0: 0n,
      idle1: 0n,
    });
  });

  it("follows the shared currency into the slot it occupies at the destination", () => {
    // FRAX is the source's currency1 and the destination's currency0.
    expect(freedForDestination(KEY, 10n, 20n, SLOT_SHIFTED)).toEqual({
      amount0: 20n,
      amount1: 0n,
      idle0: 10n,
      idle1: 0n,
    });
  });

  it("declares nothing for a destination that trades neither currency", () => {
    expect(freedForDestination(KEY, 10n, 20n, FOREIGN)).toEqual({
      amount0: 0n,
      amount1: 0n,
      idle0: 10n,
      idle1: 20n,
    });
  });

  it("compares addresses case-insensitively", () => {
    const upper = { ...KEY, currency0: USDC.toUpperCase() as Address, fee: 3000 };
    expect(freedForDestination(KEY, 10n, 20n, upper)).toEqual({ amount0: 10n, amount1: 20n, idle0: 0n, idle1: 0n });
  });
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
    // Short by exactly the composition-drift margin withdraw holds back for the same stale read
    // (the audit's U8; it was the 50 bps slippage figure) — basis points, not a slice of the position.
    expect(p.add.amount0Desired).toBe((1_000_000n * BigInt(10_000 - COMPOSITION_DRIFT_BPS)) / 10_000n);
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

  // The mirror of the above: a range above the live price wants token0, so the pre-swap buys it.
  it("credits the bought side when the pre-swap runs the other way", () => {
    const swapAmountIn = 100_000n;
    const p = planMove(
      source(),
      { key: KEY, tickLower: -60, tickUpper: 60, sqrtPriceX96: AT_PARITY },
      { preSwap: { zeroForOne: false, swapAmountIn } },
    );
    const out = estimateSwapOut(AT_PARITY, false, swapAmountIn, KEY.fee);
    expect(p.add.zeroForOne).toBe(false);
    expect(p.add.amount1Desired).toBeLessThan(900_000n);
    expect(p.add.amount0Desired).toBeGreaterThan(1_000_000n);
    expect(p.add.amount0Desired).toBeLessThanOrEqual(1_000_000n + out);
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

  // The move that could not work: an ETH/USDC position aimed at WBTC/USDT. Nothing the position frees
  // can pay for that add, and before this check the planner produced one anyway — declaring wei of ETH
  // as raw units of WBTC, which the pool's own price ratio then made look plausible.
  it("refuses a destination that trades neither of the position's currencies", () => {
    expect(() =>
      planMove(source(), { key: FOREIGN, tickLower: -60, tickUpper: 60, sqrtPriceX96: AT_PARITY }),
    ).toThrow(/trades neither/);
  });

  it("declares only the shared side, and reports the rest as idle", () => {
    // A range above the price takes token0 only, so the carried FRAX alone can fill it.
    const p = planMove(source(), { key: SLOT_SHIFTED, tickLower: 60, tickUpper: 120, sqrtPriceX96: AT_PARITY });
    // FRAX (the source's currency1) is the destination's currency0; USDC does not travel.
    expect(p.add.amount0Desired).toBe((1_000_000n * BigInt(10_000 - COMPOSITION_DRIFT_BPS)) / 10_000n);
    expect(p.add.amount1Desired).toBe(0n);
    expect(p.idle0).toBe(1_000_000n);
    expect(p.idle1).toBe(0n);
  });

  // Guards the ordering: the balancing swap answers "what does the destination range want", so it has
  // to see the re-labelled amounts. Fed the source's slots instead, an all-FRAX position looks like it
  // already holds the token1 this range wants and no swap is planned at all.
  it("auto-balances from the re-labelled amounts, not the source's slots", () => {
    const p = planMove(
      source({ amount0: 0n, amount1: 2_000_000n }),
      { key: SLOT_SHIFTED, tickLower: -6000, tickUpper: -3000, sqrtPriceX96: AT_PARITY },
      { autoBalance: true },
    );
    expect(p.add.swapAmountIn).toBeGreaterThan(0n);
    expect(p.add.zeroForOne).toBe(true);
  });
});

// task_132. The move that reached the chain: an ARB/USDC position gone out of range downwards held only
// ARB, the destination WBTC/USDC trades only USDC of the two, the add was declared 0/0 and the contract
// reverted ZeroLiquidity.
describe("planMove refusals that would otherwise revert on chain (task_132)", () => {
  const refusal = (fn: () => unknown) => {
    try {
      fn();
      return "planned";
    } catch (e) {
      return e instanceof MoveRefused ? e.reason : `other: ${String(e)}`;
    }
  };

  it("refuses a destination that trades only the currency the position holds none of", () => {
    // All USDC (the source's currency0), none of FRAX — and SLOT_SHIFTED trades FRAX, not USDC.
    const outOfRange = source({ amount0: 1_000_000n, amount1: 0n });
    expect(
      refusal(() =>
        planMove(outOfRange, { key: SLOT_SHIFTED, tickLower: -60, tickUpper: 60, sqrtPriceX96: AT_PARITY }, { autoBalance: true }),
      ),
    ).toBe("nothing-carried");
  });

  it("still plans when the position holds the shared currency", () => {
    const heldShared = source({ amount0: 0n, amount1: 1_000_000n });
    const p = planMove(heldShared, { key: SLOT_SHIFTED, tickLower: -60, tickUpper: 60, sqrtPriceX96: AT_PARITY }, { autoBalance: true });
    expect(p.add.minLiquidity).toBeGreaterThan(0n);
  });

  it("refuses one carried side into a range around the price without a balancing swap", () => {
    // The contract mints min(L0, L1); with one side at zero that is zero.
    expect(
      refusal(() => planMove(source(), { key: SLOT_SHIFTED, tickLower: -60, tickUpper: 60, sqrtPriceX96: AT_PARITY })),
    ).toBe("zero-liquidity");
  });

  it("refuses a carried side the range cannot use at all", () => {
    // Only FRAX (destination token0) is carried, but a range below the price wants token1 only.
    expect(
      refusal(() => planMove(source(), { key: SLOT_SHIFTED, tickLower: -120, tickUpper: -60, sqrtPriceX96: AT_PARITY })),
    ).toBe("zero-liquidity");
  });
});

describe("carriesInto", () => {
  it("is false when the position holds only the currency the destination does not trade", () => {
    expect(carriesInto(KEY, { amount0: 5n, amount1: 0n }, SLOT_SHIFTED)).toBe(false);
  });
  it("is true once it holds any of the shared one", () => {
    expect(carriesInto(KEY, { amount0: 5n, amount1: 1n }, SLOT_SHIFTED)).toBe(true);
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

  // Shares currency1 with key(...), in the other slot.
  const shifted: PoolKey = {
    currency0: "0x2222222222222222222222222222222222222222",
    currency1: "0x3333333333333333333333333333333333333333",
    fee: 100,
    tickSpacing: 60,
    hooks: "0x0000000000000000000000000000000000000000",
  };
  // Shares nothing.
  const foreign: PoolKey = { ...shifted, currency0: "0x4444444444444444444444444444444444444444", fee: 200 };

  const pools = [
    { key: key(500), sqrtPriceX96: 1n },
    { key: key(3000), sqrtPriceX96: 2n },
    { key: key(10_000) }, // configured, but its price was never read
    { key: shifted, sqrtPriceX96: 3n },
    { key: foreign, sqrtPriceX96: 4n },
  ];

  it("excludes the pool the position is already in", () => {
    expect(moveDestinations(pools, key(500), id).map((p) => p.key.fee)).toEqual([3000, 100]);
  });

  // The list used to offer every other pool. A move funds its add out of what the source frees, so a
  // destination with no currency in common can only ever owe a token the manager does not hold.
  it("excludes a pool that trades neither of the position's currencies", () => {
    expect(moveDestinations(pools, key(500), id).some((p) => p.key.fee === 200)).toBe(false);
  });

  it("keeps a pool that shares one currency, whichever slot it sits in", () => {
    expect(moveDestinations(pools, key(500), id).some((p) => p.key.fee === 100)).toBe(true);
  });

  // A destination with no live price cannot be sized against — the planner has nothing to compute the
  // add from — so it is left out rather than offered and rejected on submit.
  it("excludes a pool whose price could not be read", () => {
    expect(moveDestinations(pools, key(500), id).some((p) => p.key.fee === 10_000)).toBe(false);
  });

  it("matches ids case-insensitively, so a checksummed key is still the same pool", () => {
    const upper = { ...key(500), currency0: key(500).currency0.toUpperCase() as `0x${string}` };
    expect(moveDestinations(pools, upper, (k) => id(k).toLowerCase()).map((p) => p.key.fee)).toEqual([3000, 100]);
  });

  it("is empty when the manager has only the pool the position sits in", () => {
    expect(moveDestinations([pools[0]], key(500), id)).toEqual([]);
  });

  it("drops a pool the position would carry nothing into, given its current amounts (task_132)", () => {
    // Holding only currency0 (0x1111…); `shifted` trades currency1 and 0x3333…, so it carries nothing.
    const held = { amount0: 10n, amount1: 0n };
    expect(moveDestinations(pools, key(500), id, held).map((p) => p.key.fee)).toEqual([3000]);
    // Holding some of currency1 keeps it.
    expect(moveDestinations(pools, key(500), id, { amount0: 10n, amount1: 1n }).map((p) => p.key.fee)).toEqual([3000, 100]);
  });

  it("treats an absent pool list as no destinations rather than throwing", () => {
    expect(moveDestinations(undefined, key(500), id)).toEqual([]);
  });
});

// The audit's R3. The add is sized by the contract at the price the move's own pre-swap leaves, but
// the floor used to be measured only around spot — so a move into a thin pool reverted
// MinLiquidityNotMet on nothing but its own swap. With the destination's liquidity the leg aims the
// floor at the post-swap price too.
describe("planMove floors the add at the price its own pre-swap leaves (R3)", () => {
  const DEST: PoolKey = { ...KEY, fee: 3000 };
  const [lo, hi] = [-120, 120];
  const sqrtA = getSqrtRatioAtTick(lo);
  const sqrtB = getSqrtRatioAtTick(hi);
  // ~0.2e6 of token0 into 5e7 of liquidity moves the price ~−80 bps: inside the ±100 bps the swap's own
  // limit allows at 50 bps of √P, and far outside the ±50 bps band the floor used to cover.
  const thin = 50_000_000n;
  const preSwap = { zeroForOne: true, swapAmountIn: 200_000n };
  const pos = source({ amount0: 1_200_000n, amount1: 800_000n });
  const dest = { key: DEST, tickLower: lo, tickUpper: hi, sqrtPriceX96: AT_PARITY };
  const afterSwap = sqrtPriceAfterSwap(AT_PARITY, thin, true, (preSwap.swapAmountIn * 997n) / 1000n);
  const minted = (p: ReturnType<typeof planMove>) =>
    getLiquidityForAmounts(afterSwap, sqrtA, sqrtB, p.add.amount0Desired, p.add.amount1Desired);

  it("used to demand more than the add mints after the swap", () => {
    const blind = planMove(pos, dest, { preSwap });
    expect(minted(blind)).toBeLessThan(blind.add.minLiquidity);
  });

  it("clears the floor once the destination's liquidity is known", () => {
    const aimed = planMove(pos, { ...dest, liquidity: thin }, { preSwap });
    expect(minted(aimed)).toBeGreaterThanOrEqual(aimed.add.minLiquidity);
    // …and is still a floor, not a waiver.
    expect(aimed.add.minLiquidity).toBeGreaterThan(0n);
  });

  it("reports a cut auto-balance instead of sending one the pool cannot absorb", () => {
    const one = source({ amount0: 2_000_000n, amount1: 0n });
    const deep = planMove(one, { ...dest, liquidity: 10n ** 15n }, { autoBalance: true });
    const shallow = planMove(one, { ...dest, liquidity: thin }, { autoBalance: true });
    expect(deep.swapClamped).toBe(false);
    expect(shallow.swapClamped).toBe(true);
    expect(shallow.add.swapAmountIn).toBeLessThan(deep.add.swapAmountIn);
  });
});
