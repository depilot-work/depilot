import { describe, expect, it } from "vitest";
import { encodeFunctionData, type Address, type Hex } from "viem";
import { VolatileLPManagerAbi } from "@abi/index";
import type { PoolKey } from "@/lib/types";
import {
  MoveRefused,
  bridgeRoutes,
  carriesInto,
  freedForDestination,
  leavesUnsharedSide,
  moveCall,
  moveDestinations,
  planMove,
  roundTripCurrency,
  type MoveSource,
} from "./move";
import { MOVE_BRIDGE_SELECTOR, MOVE_SELECTOR } from "@/lib/moveSupport";
import { getLiquidityForAmounts, getSqrtRatioAtTick, poolIdOf, sqrtPriceAfterSwap } from "./allocate";
import { estimateSwapOut } from "./volatileAllocate";
import { COMPOSITION_DRIFT_BPS } from "./constants";
import { ARB_USDC, ARB_USDT, ZERO } from "@/test/fixtures";

// 0xFd08… was named FRAX here and USDT elsewhere; it is Arbitrum's USD₮0 (the audit's M10).
const USDC = ARB_USDC;
const USDT = ARB_USDT;
const OTHER = "0xffffffffffffffffffffffffffffffffffffffff" as Address;

const KEY: PoolKey = {
  currency0: USDC,
  currency1: USDT,
  fee: 500,
  tickSpacing: 60,
  hooks: ZERO,
};

// Shares USDT with KEY, but USDT is its currency0 — the case a slot-wise copy gets wrong silently.
const SLOT_SHIFTED: PoolKey = { currency0: USDT, currency1: OTHER, fee: 500, tickSpacing: 60, hooks: ZERO };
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
    // USDT is the source's currency1 and the destination's currency0.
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
    // A range above the price takes token0 only, so the carried USDT alone can fill it.
    const p = planMove(source(), { key: SLOT_SHIFTED, tickLower: 60, tickUpper: 120, sqrtPriceX96: AT_PARITY });
    // USDT (the source's currency1) is the destination's currency0; USDC does not travel.
    expect(p.add.amount0Desired).toBe((1_000_000n * BigInt(10_000 - COMPOSITION_DRIFT_BPS)) / 10_000n);
    expect(p.add.amount1Desired).toBe(0n);
    expect(p.idle0).toBe(1_000_000n);
    expect(p.idle1).toBe(0n);
  });

  // Guards the ordering: the balancing swap answers "what does the destination range want", so it has
  // to see the re-labelled amounts. Fed the source's slots instead, an all-USDT position looks like it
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
    // All USDC (the source's currency0), none of USDT — and SLOT_SHIFTED trades USDT, not USDC.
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
    // Only USDT (destination token0) is carried, but a range below the price wants token1 only.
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

// task_058 / task_060. A v2.2 manager reaches a destination that shares nothing with the position by
// swapping in a third configured pool between the pull and the add. The four-token layout is the
// contract's own test (VolatileLPManagerMoveBridgeTest): source E/A, bridge E/U, destination U/T.
describe("planMove through a bridge (task_058)", () => {
  const E = "0x1000000000000000000000000000000000000000" as Address;
  const A = "0x2000000000000000000000000000000000000000" as Address;
  const U = "0x3000000000000000000000000000000000000000" as Address;
  const T = "0x4000000000000000000000000000000000000000" as Address;
  const pk = (c0: Address, c1: Address, fee = 500): PoolKey => ({ currency0: c0, currency1: c1, fee, tickSpacing: 60, hooks: ZERO });
  const SRC = pk(E, A);
  const DST = pk(U, T);
  const E_U = pk(E, U);
  const A_T = pk(A, T, 3000);
  const DEEP = 10n ** 18n;
  const priced = (key: PoolKey, liquidity = DEEP) => ({ key, sqrtPriceX96: AT_PARITY, liquidity });
  const pos = (amount0 = 1_000_000n, amount1 = 1_000_000n, sqrtPriceX96 = AT_PARITY): MoveSource => ({
    salt: SALT,
    key: SRC,
    liquidity: 1_000_000n,
    amount0,
    amount1,
    sqrtPriceX96,
  });
  const dest = { key: DST, tickLower: -600, tickUpper: 600, sqrtPriceX96: AT_PARITY, liquidity: DEEP };
  const shade = (v: bigint) => (v * BigInt(10_000 - COMPOSITION_DRIFT_BPS)) / 10_000n;

  it("still refuses a manager that cannot bridge (v2.1): no-shared-currency", () => {
    expect(() => planMove(pos(), dest, { autoBalance: true })).toThrow(expect.objectContaining({ reason: "no-shared-currency" }));
  });

  it("bridges E→U and lands the bought side in the destination", () => {
    const plan = planMove(pos(), dest, { autoBalance: true, bridge: { pools: [priced(SRC), priced(E_U), priced(DST)] } });
    expect(plan.bridge).toBeDefined();
    expect(plan.bridge!.poolId).toBe(poolIdOf(E_U));
    // E is the bridge pool's currency0, so selling it is zeroForOne.
    expect(plan.bridge!.zeroForOne).toBe(true);
    expect(plan.bridge!.amountIn).toBe(shade(1_000_000n));
    expect(plan.bridge!.minOut).toBeGreaterThan(0n);
    expect(plan.bridge!.minOut).toBeLessThan(plan.bridge!.amountIn);
    // Price limit below spot for a zeroForOne swap.
    expect(plan.bridge!.priceLimit).toBeLessThan(AT_PARITY);
    expect(plan.bridgeKey).toEqual(E_U);
    expect(plan.bridgeClamped).toBe(false);
    // The destination is entered with U, balanced into T in the destination pool — selling U, never E.
    expect(plan.add.poolId).toBe(poolIdOf(DST));
    expect(plan.add.swapAmountIn).toBeGreaterThan(0n);
    expect(plan.add.zeroForOne).toBe(true);
    // Never more U declared than the bridge guarantees.
    expect(plan.add.amount0Desired + plan.add.swapAmountIn).toBeLessThanOrEqual(plan.bridge!.minOut);
    // A is not bridged and stays idle in full; of E, only the shading margin stays.
    expect(plan.idle1).toBe(1_000_000n);
    expect(plan.idle0).toBe(1_000_000n - plan.bridge!.amountIn);
  });

  it("encodes the four-argument overload only when there is a bridge", () => {
    const bridged = planMove(pos(), dest, { autoBalance: true, bridge: { pools: [priced(E_U)] } });
    const direct = planMove(source(), { key: { ...KEY, fee: 3000 }, tickLower: -600, tickUpper: 600, sqrtPriceX96: AT_PARITY });
    expect(moveCall(bridged)).toHaveLength(4);
    expect(moveCall(direct)).toHaveLength(3);
    const sel = (args: ReturnType<typeof moveCall>) =>
      encodeFunctionData({ abi: VolatileLPManagerAbi, functionName: "moveLiquidity", args }).slice(0, 10);
    expect(sel(moveCall(bridged))).toBe(MOVE_BRIDGE_SELECTOR);
    expect(sel(moveCall(direct))).toBe(MOVE_SELECTOR);
  });

  it("refuses with no-bridge-pool when no configured pool connects the two", () => {
    expect(() => planMove(pos(), dest, { bridge: { pools: [priced(SRC), priced(DST)] } })).toThrow(
      expect.objectContaining({ reason: "no-bridge-pool" }),
    );
  });

  it("ignores a connecting pool with no price, or with a dynamic fee", () => {
    const unpriced = { key: E_U };
    const dynamic = priced({ ...E_U, fee: 0x800000 });
    expect(() => planMove(pos(), dest, { bridge: { pools: [unpriced, dynamic] } })).toThrow(
      expect.objectContaining({ reason: "no-bridge-pool" }),
    );
  });

  it("bridges the side worth more at the source price when either could go", () => {
    const pools = [priced(E_U), priced(A_T)];
    // At parity with equal amounts E (currency0) and A are worth the same; tip the price so A is worth more.
    const cheapE = getSqrtRatioAtTick(-20_000); // ~0.135 A per E
    const plan = planMove(pos(1_000_000n, 1_000_000n, cheapE), dest, { autoBalance: true, bridge: { pools } });
    expect(plan.bridge!.poolId).toBe(poolIdOf(A_T));
    // Expensive E: E wins.
    const dearE = getSqrtRatioAtTick(20_000);
    expect(planMove(pos(1_000_000n, 1_000_000n, dearE), dest, { autoBalance: true, bridge: { pools } }).bridge!.poolId).toBe(poolIdOf(E_U));
  });

  it("only bridges a side the position actually holds", () => {
    // All in A: only the A→T route can carry anything.
    const plan = planMove(pos(0n, 1_000_000n), dest, { autoBalance: true, bridge: { pools: [priced(E_U), priced(A_T)] } });
    expect(plan.bridge!.poolId).toBe(poolIdOf(A_T));
    // All in A, and only an E bridge exists: nothing to bridge.
    expect(() => planMove(pos(0n, 1_000_000n), dest, { bridge: { pools: [priced(E_U)] } })).toThrow(
      expect.objectContaining({ reason: "no-bridge-pool" }),
    );
  });

  it("cuts the bridge to what a thin bridge pool absorbs, and leaves the rest idle", () => {
    const deep = planMove(pos(), dest, { autoBalance: true, bridge: { pools: [priced(E_U)] } });
    const thin = planMove(pos(), dest, { autoBalance: true, bridge: { pools: [priced(E_U, 50_000_000n)] } });
    expect(thin.bridgeClamped).toBe(true);
    expect(thin.bridge!.amountIn).toBeLessThan(deep.bridge!.amountIn);
    expect(thin.idle0).toBe(1_000_000n - thin.bridge!.amountIn);
  });

  it("bridges an out-of-range position that holds only the currency the destination lacks (task_132)", () => {
    // Source E/A all in A, destination E/U shares E — but the position holds none of it. The source pool
    // itself is the bridge: sell A for E there, then enter E/U.
    const dst = { ...dest, key: E_U };
    expect(() => planMove(pos(0n, 1_000_000n), dst, { autoBalance: true })).toThrow(expect.objectContaining({ reason: "nothing-carried" }));
    const plan = planMove(pos(0n, 1_000_000n), dst, { autoBalance: true, bridge: { pools: [priced(SRC), priced(E_U)] } });
    expect(plan.bridge!.poolId).toBe(poolIdOf(SRC));
    // A is SRC's currency1: selling it is oneForZero.
    expect(plan.bridge!.zeroForOne).toBe(false);
    // The destination balances E → U, which buys nothing the bridge sold.
    expect(plan.add.zeroForOne).toBe(true);
  });

  it("partial moves bridge the freed share only", () => {
    const plan = planMove(pos(), dest, { liquidity: 250_000n, autoBalance: true, bridge: { pools: [priced(E_U)] } });
    expect(plan.bridge!.amountIn).toBe(shade(250_000n));
  });

  // task_060, both rules, over every route shape the four tokens allow: the bridge never sells more
  // than the move frees of that currency, and no later swap buys back what an earlier one sold.
  it("never produces a plan that breaks the operator swap rules", () => {
    const all = [E, A, U, T];
    let bridged = 0;
    const pairs: PoolKey[] = [];
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) pairs.push(pk(all[i], all[j]));
    for (const d of pairs) {
      if (poolIdOf(d) === poolIdOf(SRC)) continue;
      for (const held of [
        [1_000_000n, 1_000_000n],
        [0n, 1_000_000n],
        [1_000_000n, 0n],
      ] as const) {
        let plan;
        try {
          plan = planMove(pos(held[0], held[1]), { ...dest, key: d }, { autoBalance: true, bridge: { pools: pairs.map((k) => priced(k)) } });
        } catch (e) {
          expect(e).toBeInstanceOf(MoveRefused);
          continue;
        }
        const swaps: { sell: Address; buy: Address }[] = [];
        if (plan.bridge) {
          bridged++;
          const k = plan.bridgeKey!;
          const sell = plan.bridge.zeroForOne ? k.currency0 : k.currency1;
          const freed = sell === SRC.currency0 ? held[0] : held[1];
          expect(plan.bridge.amountIn).toBeLessThanOrEqual(freed);
          swaps.push({ sell, buy: plan.bridge.zeroForOne ? k.currency1 : k.currency0 });
        }
        if (plan.add.swapAmountIn > 0n) {
          swaps.push({
            sell: plan.add.zeroForOne ? d.currency0 : d.currency1,
            buy: plan.add.zeroForOne ? d.currency1 : d.currency0,
          });
        }
        expect(roundTripCurrency(swaps)).toBeUndefined();
      }
    }
    // The sweep has to have exercised the bridge, or it proves nothing about it.
    expect(bridged).toBeGreaterThan(5);
  });
});

describe("roundTripCurrency (task_060's OperatorSwapRoundTrip, in execution order)", () => {
  const X = "0x1000000000000000000000000000000000000000" as Address;
  const Y = "0x2000000000000000000000000000000000000000" as Address;
  const Z = "0x3000000000000000000000000000000000000000" as Address;
  it("allows a chain and repeats in one direction", () => {
    expect(roundTripCurrency([{ sell: X, buy: Y }, { sell: Y, buy: Z }])).toBeUndefined();
    expect(roundTripCurrency([{ sell: X, buy: Y }, { sell: X, buy: Y }])).toBeUndefined();
  });
  it("names the currency bought back, directly or through a cycle", () => {
    expect(roundTripCurrency([{ sell: X, buy: Y }, { sell: Y, buy: X }])).toBe(X);
    expect(roundTripCurrency([{ sell: X, buy: Y }, { sell: Y, buy: Z }, { sell: Z, buy: X }])).toBe(X);
  });
  it("compares addresses case-insensitively", () => {
    expect(roundTripCurrency([{ sell: X, buy: Y }, { sell: Y, buy: X.toUpperCase() as Address }])).toBeDefined();
  });
});

describe("bridgeRoutes and moveDestinations with a bridge", () => {
  const E = "0x1000000000000000000000000000000000000000" as Address;
  const A = "0x2000000000000000000000000000000000000000" as Address;
  const U = "0x3000000000000000000000000000000000000000" as Address;
  const T = "0x4000000000000000000000000000000000000000" as Address;
  const pk = (c0: Address, c1: Address): PoolKey => ({ currency0: c0, currency1: c1, fee: 500, tickSpacing: 60, hooks: ZERO });
  const pools = [pk(E, A), pk(E, U), pk(U, T)].map((key) => ({ key, sqrtPriceX96: AT_PARITY, liquidity: 10n ** 18n }));

  it("finds the single hop from a source currency to a destination currency", () => {
    const r = bridgeRoutes(pk(E, A), pk(U, T), pools);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ sell: E, buy: U });
  });

  it("offers a no-shared-currency destination only when the manager can bridge", () => {
    expect(moveDestinations(pools, pk(E, A), poolIdOf).map((p) => poolIdOf(p.key))).toEqual([poolIdOf(pk(E, U))]);
    expect(moveDestinations(pools, pk(E, A), poolIdOf, undefined, { bridge: true }).map((p) => poolIdOf(p.key))).toEqual([
      poolIdOf(pk(E, U)),
      poolIdOf(pk(U, T)),
    ]);
  });

  it("drops it again when the position holds none of the currency the bridge sells", () => {
    const held = { amount0: 0n, amount1: 5n }; // all A; only E bridges to U/T
    expect(moveDestinations(pools, pk(E, A), poolIdOf, held, { bridge: true }).some((p) => poolIdOf(p.key) === poolIdOf(pk(U, T)))).toBe(false);
  });
});

// task_336. A manager whose pools mix native ETH and WETH: a move between them shares USDC and used to
// strand the other side — the live case left 29% of the capital idle in WETH, which no ETH pool can use
// and an operator cannot wrap. On a v2.2 manager the planner now bridges that side into USDC, in the
// source pool itself, and the destination's balancing swap buys the ETH.
describe("planMove bridges the side the destination does not trade (task_336)", () => {
  const ETH = ZERO;
  const USD = "0x3000000000000000000000000000000000000000" as Address;
  const WETH = "0x4200000000000000000000000000000000000006" as Address;
  const pk = (c0: Address, c1: Address, fee: number, tickSpacing: number): PoolKey => ({ currency0: c0, currency1: c1, fee, tickSpacing, hooks: ZERO });
  // Currencies sort by address: ETH (0x0) < USD (0x30…) < WETH (0x42…).
  const WETH_USD = pk(USD, WETH, 3000, 60);
  const ETH_USD = pk(ETH, USD, 500, 10);
  const DEEP = 10n ** 18n;
  const priced = (key: PoolKey, liquidity = DEEP) => ({ key, sqrtPriceX96: AT_PARITY, liquidity });
  const pos: MoveSource = { salt: SALT, key: WETH_USD, liquidity: 1_000_000n, amount0: 1_000_000n, amount1: 1_000_000n, sqrtPriceX96: AT_PARITY };
  const dest = { key: ETH_USD, tickLower: -600, tickUpper: 600, sqrtPriceX96: AT_PARITY, liquidity: DEEP };
  const shade = (v: bigint) => (v * BigInt(10_000 - COMPOSITION_DRIFT_BPS)) / 10_000n;

  it("without the bridge overload the WETH side stays idle, as before", () => {
    const plan = planMove(pos, dest, { autoBalance: true });
    expect(plan.bridge).toBeUndefined();
    expect(plan.idle1).toBe(1_000_000n);
    expect(moveCall(plan)).toHaveLength(3);
  });

  it("on a v2.2 manager sells the WETH for USD in the source pool and carries it", () => {
    const plan = planMove(pos, dest, { autoBalance: true, bridge: { pools: [priced(WETH_USD), priced(ETH_USD)] } });
    expect(plan.bridge).toBeDefined();
    expect(plan.bridge!.poolId).toBe(poolIdOf(WETH_USD));
    // WETH is the source pool's currency1: selling it is oneForZero.
    expect(plan.bridge!.zeroForOne).toBe(false);
    expect(plan.bridge!.amountIn).toBe(shade(1_000_000n));
    expect(plan.idle0).toBe(0n);
    expect(plan.idle1).toBe(1_000_000n - plan.bridge!.amountIn);
    expect(moveCall(plan)).toHaveLength(4);
    // Both the freed USD and what the bridge bought reach the destination; the balancing swap sells
    // USD for ETH, never buying back the WETH the bridge sold.
    expect(plan.add.zeroForOne).toBe(false);
    expect(plan.add.amount1Desired + plan.add.swapAmountIn).toBeGreaterThan(shade(1_000_000n));
    expect(plan.add.amount1Desired + plan.add.swapAmountIn).toBeLessThanOrEqual(1_000_000n + plan.bridge!.minOut);
  });

  it("sizes a bridge in the source pool against the depth left after the pull", () => {
    // The source pool holds little more than the position itself: after the pull it is thin.
    const full = planMove(pos, dest, { autoBalance: true, bridge: { pools: [priced(WETH_USD, 10n ** 18n)] } });
    const thin = planMove(pos, dest, { autoBalance: true, bridge: { pools: [priced(WETH_USD, 1_000_000n + 50_000_000n)] } });
    expect(full.bridgeClamped).toBe(false);
    expect(thin.bridgeClamped).toBe(true);
    expect(thin.bridge!.amountIn).toBeLessThan(full.bridge!.amountIn);
  });

  it("leaves the side idle when no pool connects it", () => {
    const plan = planMove(pos, dest, { autoBalance: true, bridge: { pools: [priced(ETH_USD)] } });
    expect(plan.bridge).toBeUndefined();
    expect(plan.idle1).toBe(1_000_000n);
  });

  it("sells WETH already idle on the manager together with the freed WETH (task_337)", () => {
    const idle = [{ currency: WETH, amount: 300_000n }, { currency: USD, amount: 999n }];
    const plan = planMove(pos, dest, { autoBalance: true, bridge: { pools: [priced(WETH_USD), priced(ETH_USD)], idle } });
    expect(plan.bridge!.amountIn).toBe(shade(1_000_000n) + 300_000n);
    // The freed WETH is bridged except the shading margin; the idle part was never in idle1.
    expect(plan.idle1).toBe(1_000_000n - shade(1_000_000n));
    // USD is traded by the destination: its idle is not the bridge's business.
    expect(plan.bridge!.zeroForOne).toBe(false);
  });

  it("clears idle WETH even when the position frees no WETH at all", () => {
    const usdOnly: MoveSource = { ...pos, amount1: 0n };
    const plan = planMove(usdOnly, dest, { autoBalance: true, bridge: { pools: [priced(WETH_USD)], idle: [{ currency: WETH, amount: 500_000n }] } });
    expect(plan.bridge!.amountIn).toBe(500_000n);
    expect(plan.idle1).toBe(0n);
  });

  it("leavesUnsharedSide tells when a bridge is worth reading for", () => {
    expect(leavesUnsharedSide(WETH_USD, { amount0: 1n, amount1: 1n }, ETH_USD)).toBe(true);
    expect(leavesUnsharedSide(WETH_USD, { amount0: 1n, amount1: 0n }, ETH_USD)).toBe(false);
  });
});
