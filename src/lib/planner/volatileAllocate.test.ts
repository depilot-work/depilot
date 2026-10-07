import { describe, it, expect } from "vitest";
import { positionView } from "@/test/fixtures";
import { parseUnits } from "viem";
import {
  planVolatileAllocLeg,
  saltForRange,
  estimateSwapOut,
  positionOnRange,
  freeSaltForRange,
  buildVolatileAllocRow,
  guardPreSwap,
  sqrtPriceAfterPreSwap,
} from "./volatileAllocate";
import { getAmountsForLiquidity, getLiquidityForAmounts, getSqrtRatioAtTick, poolIdOf } from "./allocate";
import type { PoolKey } from "@/lib/types";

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
  // ETH(18, $2500) / USDC(6, $1) pool. The pool's own price has to agree with the feed: the row
  // takes its proportion and its amounts from the pool price (task_124), so a fixture pool at raw
  // price 1 — 10^12 USDC per ETH — would size the ETH side at nothing. Tick −198080 is $2500.05, and
  // a band centred on it asks for half/half.
  const ethUsdc: PoolKey = { currency0: A, currency1: B, fee: 500, tickSpacing: 10, hooks: ZERO };
  const rowBase = {
    key: ethUsdc,
    tickLower: -199080,
    tickUpper: -197080,
    sqrtPriceX96: getSqrtRatioAtTick(-198080),
    usd: 1000,
    dec0: 18,
    dec1: 6,
    sym0: "ETH",
    sym1: "USDC",
    price0: 2500,
    price1: 1,
  };

  // task_154: a slippage past 10 000 bps used to throw out of the row's render.
  it("takes a slippage past 10 000 bps without throwing", () => {
    expect(() => buildVolatileAllocRow({ ...rowBase, idle0: 10n ** 18n, idle1: 0n, slippageBps: 15_000 })).not.toThrow();
  });

  // task_161: a fractional slippage threw in the pre-swap's BigInt maths.
  it("takes a fractional slippage without throwing", () => {
    expect(() => buildVolatileAllocRow({ ...rowBase, idle0: 10n ** 18n, idle1: 0n, slippageBps: 12.5 })).not.toThrow();
    expect(() => buildVolatileAllocRow({ ...rowBase, idle0: 0n, idle1: 10n ** 10n, slippageBps: 0.5 })).not.toThrow();
  });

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
    // 0.2 ETH, to the rounding of a band centred a fraction of a tick off the price.
    expect(Number(r!.leg.swapAmountIn) / 2e17).toBeCloseTo(1, 6);
    expect(r!.used1).toBe(0n); // token1 LP side is funded by the swap output, not idle
    expect(r!.used0).toBe(r!.leg.swapAmountIn + r!.lp0); // token0 pays the swap + its LP side
  });

  it("single-sided token1 (USDC only) → swaps token1 → token0", () => {
    // need1 = 500 USDC = 5e8; needs idle1 >= 2*need1 = 1e9
    const r = buildVolatileAllocRow({ ...rowBase, idle0: 0n, idle1: 2_000_000_000n });
    expect(r).not.toBeNull();
    expect(r!.leg.zeroForOne).toBe(false);
    expect(r!.swapShort).toBe("ETH");
    expect(Number(r!.leg.swapAmountIn) / 5e8).toBeCloseTo(1, 6); // 500 USDC, as above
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

  // Regression (task_048): the pre-swap can only move what the surplus side holds, so a row asked to
  // deploy more than its two sides are worth stays short of its LP need. Booking "all of idle" there
  // hid the shortfall from the overspend guard and shipped a leg that mints under minLiquidity.
  it("books the real need when the pre-swap cannot cover the deficit", () => {
    // $1200 row ⇒ $600 a side. ETH is short by $200, USDC is over by only $100, so the swap moves
    // $100 and the ETH side still lands at $500 against an LP need of $582.
    const idle0 = parseUnits("0.16", 18); // $400 of ETH
    const idle1 = 700_000_000n; // $700 USDC
    const r = buildVolatileAllocRow({ ...rowBase, usd: 1200, idle0, idle1 })!;
    expect(r.swapUsd).toBeGreaterThan(0); // it still swaps everything it can
    expect(r.used0).toBe(r.lp0); // …and reports the ETH it truly needs, which is more than idle0
    expect(r.used0 > idle0).toBe(true); // ⇒ deriveVolatileAllocationPlan.over blocks the batch
  });

  // Regression (task_048 review): the swap arrives net of the pool fee. Crediting the short side with
  // the gross input clears the check by more than minLiquidity's whole tolerance on a 1% pool.
  it("counts the pre-swap net of the pool fee", () => {
    const onePct: PoolKey = { ...ethUsdc, fee: 10_000 };
    // $1000 row ⇒ $500 a side, $485 of LP. ETH holds $286 and USDC is $200 over, so the swap is
    // capped at $200: gross, the ETH side reaches $485.90; net of 1% it reaches $484 and the leg
    // would mint under minLiquidity.
    const idle0 = parseUnits("0.1144", 18); // $286 of ETH
    const idle1 = 700_000_000n; // $700 USDC
    const gross = buildVolatileAllocRow({ ...rowBase, key: ethUsdc, usd: 1000, idle0, idle1 })!;
    const net = buildVolatileAllocRow({ ...rowBase, key: onePct, usd: 1000, idle0, idle1 })!;
    expect(gross.used0).toBe(idle0); // 0.05% pool: the swap covers it
    expect(net.used0).toBe(net.lp0); // 1% pool: it does not, so the row books its real need
  });

  it("does not call a row under-funded over one base unit of rounding", () => {
    // A 6-decimal slice can only hit its target to within a microdollar; that is not a shortfall.
    const idle0 = parseUnits("0.19999999", 18); // $499.99998 of ETH — a hair under the $500 half
    const idle1 = 500_000_010n; // $500.00001 USDC — a hair over it
    const r = buildVolatileAllocRow({ ...rowBase, usd: 1000, idle0, idle1 })!;
    expect(r.swapUsd).toBeGreaterThan(0);
    expect(r.used0).toBe(idle0); // deficit side still books its slice, not a phantom need
    expect(r.used1 <= idle1).toBe(true);
  });
});

// task_049: an open-new row must land ON an existing position when the range already has one, not
// beside it. Matching by salt cannot see that after a recenter, which keeps the original salt.
describe("positionOnRange", () => {
  const pid = poolIdOf(key);
  const other: PoolKey = { ...key, fee: 500, tickSpacing: 10 };
  const recentered = positionView({
    salt: ("0x" + "ec".repeat(32)) as `0x${string}`, // NOT saltForRange(pid, -60, 60)
    key,
    tickLower: -60,
    tickUpper: 60,
    liquidity: 5n,
  });

  it("finds a position sitting on the range whatever its salt is", () => {
    const found = positionOnRange([recentered], pid, -60, 60);
    expect(found?.salt).toBe(recentered.salt);
    // …and that salt is emphatically not the one the range derives, which is the whole failure mode.
    expect(saltForRange(pid, -60, 60)).not.toBe(recentered.salt);
  });

  it("adopting it produces a leg that tops up rather than opening a twin", () => {
    const found = positionOnRange([recentered], pid, -60, 60)!;
    const leg = planVolatileAllocLeg({
      key,
      tickLower: -60,
      tickUpper: 60,
      sqrtPriceX96: Q96,
      amount0Desired: 1000n,
      amount1Desired: 1000n,
      salt: found.salt,
    });
    expect(leg.salt).toBe(recentered.salt);
  });

  it("does not match another pool, another range, or a closed position", () => {
    expect(positionOnRange([recentered], poolIdOf(other), -60, 60)).toBeUndefined();
    expect(positionOnRange([recentered], pid, -120, 120)).toBeUndefined();
    expect(positionOnRange([positionView({ ...recentered, liquidity: 0n })], pid, -60, 60)).toBeUndefined();
    expect(positionOnRange(undefined, pid, -60, 60)).toBeUndefined();
    expect(positionOnRange([], pid, -60, 60)).toBeUndefined();
  });

  it("picks the position on the range out of several in the pool", () => {
    const elsewhere = positionView({ salt: ("0x" + "aa".repeat(32)) as `0x${string}`, key, tickLower: -600, tickUpper: -300, liquidity: 9n });
    expect(positionOnRange([elsewhere, recentered], pid, -60, 60)?.salt).toBe(recentered.salt);
  });

  // Review regression: the seeded band centres on round(tick/spacing)*spacing, so a fraction of a
  // percent of price movement slides it a whole spacing. Exact-tick matching would open a twin
  // overlapping the original by 99% — the same split position the task exists to prevent.
  it("adopts a position the drifted seed still covers", () => {
    // -66…54 against the position's -60…60: overlap 114/126 = 0.90, the seed centre one tick over.
    expect(positionOnRange([recentered], pid, -66, 54)?.salt).toBe(recentered.salt);
  });

  it("leaves a genuinely different band alone", () => {
    expect(positionOnRange([recentered], pid, -120, 0)).toBeUndefined(); // overlap 60/180 = 0.33
  });

  it("honours an operator's typed range to the tick", () => {
    expect(positionOnRange([recentered], pid, -66, 54, { exact: true })).toBeUndefined();
    expect(positionOnRange([recentered], pid, -60, 60, { exact: true })?.salt).toBe(recentered.salt);
  });

  it("does not adopt across a real change of width", () => {
    // The manager's own ETH/USDC 0.3% bands: ±4530 vs ±6000 overlap 0.76, well under the threshold.
    const wide = positionView({ salt: ("0x" + "bb".repeat(32)) as `0x${string}`, key, tickLower: -205440, tickUpper: -196380, liquidity: 3n });
    expect(positionOnRange([wide], pid, -207060, -195060)).toBeUndefined();
  });

  // task_052: that last case is right in Advanced, where the width is a choice, and wrong in Lite,
  // where there is no range control at all — a second band cannot be an intention nobody can express.
  // This is the allocate that opened 0x827c1fc5 beside 0x465f393b on the live manager.
  describe("consolidate (Lite: no range control)", () => {
    const live = positionView({ salt: ("0x" + "bb".repeat(32)) as `0x${string}`, key, tickLower: -205440, tickUpper: -196380, liquidity: 3n });

    it("adopts the live position whatever the overlap", () => {
      expect(positionOnRange([live], pid, -206940, -194940, { consolidate: true, tick: -200954 })?.salt).toBe(live.salt);
    });

    it("still opens when nothing in the pool holds the live price", () => {
      // Price outside the position ⇒ a two-sided top-up is impossible; a fresh centred band is right.
      expect(positionOnRange([live], pid, -100000, -88000, { consolidate: true, tick: -94000 })).toBeUndefined();
    });

    it("picks the best-overlapping live position when several qualify", () => {
      const tighter = positionView({ salt: ("0x" + "cc".repeat(32)) as `0x${string}`, key, tickLower: -206880, tickUpper: -195000, liquidity: 4n });
      const got = positionOnRange([live, tighter], pid, -206940, -194940, { consolidate: true, tick: -200954 });
      expect(got?.salt).toBe(tighter.salt);
    });

    it("refuses to consolidate without a live price rather than guessing", () => {
      expect(positionOnRange([live], pid, -206940, -194940, { consolidate: true })).toBeUndefined();
    });

    it("an operator's typed range still wins over consolidation", () => {
      expect(positionOnRange([live], pid, -206940, -194940, { consolidate: true, tick: -200954, exact: true })).toBeUndefined();
    });
  });
});

// Review regression: `recenter` keeps a salt and moves its range, so saltForRange(R) can be live at
// some other range — and the manager answers RangeMismatch, reverting every leg in the batch.
describe("freeSaltForRange", () => {
  const pid = poolIdOf(key);
  const derived = saltForRange(pid, -60, 60);

  it("is saltForRange when nothing holds it", () => {
    expect(freeSaltForRange([], pid, -60, 60)).toBe(derived);
    expect(freeSaltForRange(undefined, pid, -60, 60)).toBe(derived);
  });

  it("steps off a salt a recentered position kept while moving away", () => {
    // The position now sits at -600…-300, but still owns the salt this range derives.
    const moved = positionView({ salt: derived, key, tickLower: -600, tickUpper: -300, liquidity: 7n });
    const salt = freeSaltForRange([moved], pid, -60, 60);
    expect(salt).not.toBe(derived);
    expect(salt).toBe(freeSaltForRange([moved], pid, -60, 60)); // deterministic
  });

  it("ignores a closed position holding the salt", () => {
    const closed = positionView({ salt: derived, key, tickLower: -600, tickUpper: -300, liquidity: 0n });
    expect(freeSaltForRange([closed], pid, -60, 60)).toBe(derived);
  });
});

// task_133. minLiquidity used to be "L × (1 − slippage)", and L is levered on price — so "50 bps" held
// ~5 bps of price on a ±10 % range and half a bp on ±1 %. The floor now tolerates `slippageBps` of
// PRICE, whatever the width.
describe("minLiquidity tolerates slippage of price, not of L (task_133)", () => {
  const liqAt = (sq: bigint, tl: number, tu: number, a0: bigint, a1: bigint) =>
    getLiquidityForAmounts(sq, getSqrtRatioAtTick(tl), getSqrtRatioAtTick(tu), a0, a1);
  const shifted = (sq: bigint, bps: number) =>
    (sq * BigInt(Math.round(Math.sqrt(1 + bps / 10_000) * 1e12))) / 1_000_000_000_000n;

  // The leg behind the task: ETH/USD₮0 0.05 % on Arbitrum, ±10 %, reverted on +5 bps of price.
  it("survives the move that reverted the real leg", () => {
    const ethUsdt: PoolKey = { currency0: ZERO, currency1: B, fee: 500, tickSpacing: 10, hooks: ZERO };
    // Spot recovered from the leg's own swapPriceLimit (√P × 1.005 for a one-for-zero swap at 50 bps).
    const sq = (4134573772780290215067520n * 10_000n) / 10_050n;
    const a0 = 10_906_342_000_000_000n;
    const a1 = 29_100_000n;
    const leg = planVolatileAllocLeg({ key: ethUsdt, tickLower: -198320, tickUpper: -196320, sqrtPriceX96: sq, amount0Desired: a0, amount1Desired: a1, slippageBps: 50 });
    for (const bps of [5, -10, 25, -25, 50, -50]) {
      expect(liqAt(shifted(sq, bps), -198320, -196320, a0, a1)).toBeGreaterThanOrEqual(leg.minLiquidity);
    }
    // The old floor (est × 0.995) sat above what +5 bps mints — the revert.
    const old = (liqAt(sq, -198320, -196320, a0, a1) * 9_950n) / 10_000n;
    expect(liqAt(shifted(sq, 5), -198320, -196320, a0, a1)).toBeLessThan(old);
  });

  it("holds for every range width from ±1 % to ±50 % and every move within the tolerance", () => {
    const spacing = 10;
    for (const halfPct of [1, 5, 10, 20, 50]) {
      const half = Math.round(Math.log(1 + halfPct / 100) / Math.log(1.0001) / spacing) * spacing;
      const [tl, tu] = [-half, half];
      // Balanced amounts for L = 1e18 at parity: what a well-aimed row declares.
      const { amount0, amount1 } = getAmountsForLiquidity(Q96, getSqrtRatioAtTick(tl), getSqrtRatioAtTick(tu), 10n ** 18n);
      for (const slip of [10, 50, 100]) {
        const leg = planVolatileAllocLeg({ key, tickLower: tl, tickUpper: tu, sqrtPriceX96: Q96, amount0Desired: amount0, amount1Desired: amount1, slippageBps: slip });
        for (const bps of [-slip, -slip / 2, 0, slip / 2, slip]) {
          expect(liqAt(shifted(Q96, bps), tl, tu, amount0, amount1)).toBeGreaterThanOrEqual(leg.minLiquidity);
        }
        // …and is still a floor, not a waiver.
        expect(leg.minLiquidity).toBeGreaterThan(0n);
      }
    }
  });
});

// task_133. An operator's add is checked against the oracle at the price its own pre-swap leaves, so the
// swap is bounded the way recenter bounds it — and the row then deploys only what it will really hold.
describe("an operator's pre-swap is bounded by the spot guard (task_133)", () => {
  const ethUsdc: PoolKey = { currency0: ZERO, currency1: B, fee: 500, tickSpacing: 10, hooks: ZERO };
  const rowBase = {
    key: ethUsdc, tickLower: -199080, tickUpper: -197080, sqrtPriceX96: getSqrtRatioAtTick(-198080),
    usd: 1000, dec0: 18, dec1: 6, sym0: "ETH", sym1: "USDC", price0: 2500, price1: 1,
  };
  // Thin enough that the ~0.2 ETH swap moves the price past half of 45 bps (the cap is ~0.11 ETH), deep
  // enough that the price stays inside the range.
  const thin = 5n * 10n ** 15n;

  // The owner is not measured against the spot bound, only against the swap's own price limit — about
  // four times as much room at the default 50 bps, which this swap fits in.
  it("leaves the owner's swap alone while it fits the swap's own price limit", () => {
    const r = buildVolatileAllocRow({ ...rowBase, idle0: 10n ** 18n, idle1: 0n, poolLiquidity: thin })!;
    expect(r.swapClamped).toBe(false);
  });

  // The audit's R4: the owner's row used to be bounded by nothing, and in a pool this thin the balancing
  // swap ran the price a few hundred bps against a ~100 bps limit — SwapSlippage on every attempt.
  it("cuts the owner's swap too once it would run past its own price limit", () => {
    const r = buildVolatileAllocRow({ ...rowBase, idle0: 10n ** 18n, idle1: 0n, poolLiquidity: thin / 5n })!;
    expect(r.swapClamped).toBe(true);
    const moved = sqrtPriceAfterPreSwap(rowBase.sqrtPriceX96, thin / 5n, rowBase.key.fee, r.leg);
    // Still above the leg's own limit: the swap completes instead of partially filling.
    expect(moved).toBeGreaterThan(r.leg.swapPriceLimit);
  });

  it("cuts an operator's swap and shrinks the short side to what the cut swap delivers", () => {
    const owner = buildVolatileAllocRow({ ...rowBase, idle0: 10n ** 18n, idle1: 0n, poolLiquidity: thin })!;
    const op = buildVolatileAllocRow({ ...rowBase, idle0: 10n ** 18n, idle1: 0n, poolLiquidity: thin, spotToleranceBps: 45 })!;
    expect(op.swapClamped).toBe(true);
    expect(op.leg.swapAmountIn).toBeLessThan(owner.leg.swapAmountIn);
    expect(op.lp1).toBeLessThan(owner.lp1);
    // The deficit side is booked at its LP need, not "all of idle": it is short on purpose.
    expect(op.used1).toBe(op.lp1);
  });

  it("does not cut a swap the pool absorbs within the bound", () => {
    const r = buildVolatileAllocRow({ ...rowBase, idle0: 10n ** 18n, idle1: 0n, poolLiquidity: 10n ** 24n, spotToleranceBps: 45 })!;
    expect(r.swapClamped).toBe(false);
  });
});

describe("guardPreSwap", () => {
  it("is all zeros without a swap", () => {
    expect(guardPreSwap({ sqrtPriceX96: Q96, feePips: 3000, slippageBps: 50 })).toEqual({
      zeroForOne: false,
      swapAmountIn: 0n,
      swapPriceLimit: 0n,
      minAmountOut: 0n,
    });
  });

  it("derives the limit from √P and the floor from the fee-net spot output", () => {
    const g = guardPreSwap({ sqrtPriceX96: Q96, feePips: 3000, slippageBps: 50, preSwap: { zeroForOne: true, swapAmountIn: 1_000_000n } });
    expect(g.swapPriceLimit).toBe((Q96 * 9_950n) / 10_000n);
    expect(g.minAmountOut).toBe((997_000n * 9_950n) / 10_000n);
  });

  it("keeps a caller's own minAmountOut", () => {
    const g = guardPreSwap({ sqrtPriceX96: Q96, feePips: 3000, slippageBps: 50, preSwap: { zeroForOne: false, swapAmountIn: 10n, minAmountOut: 7n } });
    expect(g.minAmountOut).toBe(7n);
    expect(g.swapPriceLimit).toBe((Q96 * 10_050n) / 10_000n);
  });
});

// The audit's R3, at the leg: given the pool's liquidity it aims the floor at the price its own
// pre-swap leaves, which the contract is where the add is sized.
describe("planVolatileAllocLeg aims at the post-swap price itself", () => {
  const leg = { key, tickLower: -120, tickUpper: 120, sqrtPriceX96: Q96, amount0Desired: 800_000n, amount1Desired: 1_190_000n, slippageBps: 50 };
  const preSwap = { zeroForOne: true, swapAmountIn: 200_000n };
  const thin = 50_000_000n;

  it("floors what the add mints anywhere in the band around the aim", () => {
    const l = planVolatileAllocLeg({ ...leg, preSwap, poolLiquidity: thin });
    const aim = sqrtPriceAfterPreSwap(Q96, thin, key.fee, preSwap);
    expect(aim).toBeLessThan(Q96);
    for (const bps of [-50, 0, 50]) {
      const sq = (aim * BigInt(Math.round(Math.sqrt(1 + bps / 10_000) * 1e12))) / 1_000_000_000_000n;
      const L = getLiquidityForAmounts(sq, getSqrtRatioAtTick(-120), getSqrtRatioAtTick(120), leg.amount0Desired, leg.amount1Desired);
      expect(L).toBeGreaterThanOrEqual(l.minLiquidity);
    }
  });

  it("is the same as passing the aim explicitly", () => {
    const aim = sqrtPriceAfterPreSwap(Q96, thin, key.fee, preSwap);
    expect(planVolatileAllocLeg({ ...leg, preSwap, poolLiquidity: thin }).minLiquidity).toBe(
      planVolatileAllocLeg({ ...leg, preSwap, sqrtPriceAtAdd: aim }).minLiquidity,
    );
  });

  it("changes nothing without a swap or without a liquidity read", () => {
    const plain = planVolatileAllocLeg(leg).minLiquidity;
    expect(planVolatileAllocLeg({ ...leg, poolLiquidity: thin }).minLiquidity).toBe(plain);
    expect(sqrtPriceAfterPreSwap(Q96, undefined, key.fee, preSwap)).toBe(Q96);
    expect(planVolatileAllocLeg({ ...leg, preSwap }).minLiquidity).toBe(plain);
  });
});
