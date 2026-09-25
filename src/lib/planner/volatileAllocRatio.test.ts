import { describe, expect, it } from "vitest";
import { formatUnits } from "viem";
import {
  getAmountsForLiquidity,
  getLiquidityForAmounts,
  getSqrtRatioAtTick,
  rangeShare0,
  sqrtPriceAfterSwap,
} from "./allocate";
import { buildVolatileAllocRow, type VolatileRowInput } from "./volatileAllocate";
import type { PoolKey } from "@/lib/types";

// task_124: the row split its USD budget half/half by value whatever the range, so the add minted on
// the scarce side and handed the rest back to idle. The regression vector is the Arbitrum transaction
// that reported it — 0x665e73e7…2a80a0f5, $50 into ETH/USD₮0 0.3% at $1872 in a $1550–$2006 band,
// of which $33.43 reached the position.

const ETH = "0x0000000000000000000000000000000000000000" as const;
const USDT0 = "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9" as const;
const key: PoolKey = { currency0: ETH, currency1: USDT0, fee: 3000, tickSpacing: 60, hooks: ETH };

const tx: VolatileRowInput = {
  key,
  tickLower: -202860,
  tickUpper: -200280,
  sqrtPriceX96: 3427826631051160692470884n, // swapPriceLimit 3444965764706416495932238 / 1.005
  usd: 50,
  dec0: 18,
  dec1: 6,
  sym0: "ETH",
  sym1: "USD₮0",
  price0: 1883.1,
  price1: 1,
  idle0: 0n,
  idle1: 100_000_000n,
  slippageBps: 50,
};

/**
 * What VolatileLPManager does with a leg: swap exact-in (price moved by `sqrtPriceAfterSwap` when the
 * pool's liquidity is given, else not at all), size L from the desired amounts at the post-swap price,
 * and take `getAmountsForLiquidity(L)`. Returns the USD value that reached the position and the idle
 * the leg left behind in each token.
 */
function simulate(p: VolatileRowInput, poolLiquidity?: bigint) {
  const row = buildVolatileAllocRow(p)!;
  const leg = row.leg;
  const sqrtA = getSqrtRatioAtTick(p.tickLower);
  const sqrtB = getSqrtRatioAtTick(p.tickUpper);
  let bal0 = p.idle0;
  let bal1 = p.idle1;
  let sqrt = p.sqrtPriceX96;
  if (leg.swapAmountIn > 0n) {
    const net = (leg.swapAmountIn * BigInt(1_000_000 - p.key.fee)) / 1_000_000n;
    const after = poolLiquidity ? sqrtPriceAfterSwap(sqrt, poolLiquidity, leg.zeroForOne, net) : sqrt;
    // Single-tick exact-in output: Δy = L·(√P − √P′) for token0 in, Δx = L·(1/√P − 1/√P′) for token1 in.
    const Q96 = 1n << 96n;
    const out = leg.zeroForOne
      ? poolLiquidity
        ? (poolLiquidity * (sqrt - after)) / Q96
        : (net * sqrt * sqrt) / (Q96 * Q96)
      : poolLiquidity
        ? (poolLiquidity * Q96 * (after - sqrt)) / after / sqrt
        : (net * Q96 * Q96) / (sqrt * sqrt);
    if (leg.zeroForOne) {
      bal0 -= leg.swapAmountIn;
      bal1 += out;
    } else {
      bal1 -= leg.swapAmountIn;
      bal0 += out;
    }
    sqrt = after;
  }
  const L = getLiquidityForAmounts(sqrt, sqrtA, sqrtB, leg.amount0Desired, leg.amount1Desired);
  const { amount0, amount1 } = getAmountsForLiquidity(sqrt, sqrtA, sqrtB, L);
  const usd0 = (x: bigint) => p.price0! * Number(formatUnits(x, p.dec0));
  const usd1 = (x: bigint) => p.price1! * Number(formatUnits(x, p.dec1));
  return {
    row,
    L,
    minLiquidity: leg.minLiquidity,
    deployed: usd0(amount0) + usd1(amount1),
    left0: bal0 - amount0,
    left1: bal1 - amount1,
  };
}

describe("rangeShare0", () => {
  it("is 1 below the range, 0 above it, and ½ at the geometric middle", () => {
    const a = getSqrtRatioAtTick(-600);
    const b = getSqrtRatioAtTick(600);
    expect(rangeShare0(getSqrtRatioAtTick(-900), a, b)).toBe(1);
    expect(rangeShare0(getSqrtRatioAtTick(900), a, b)).toBe(0);
    expect(rangeShare0(getSqrtRatioAtTick(0), a, b)).toBeCloseTo(0.5, 6);
  });

  it("asks for 27/73 at $1872 in the $1550–$2006 band", () => {
    const s0 = rangeShare0(tx.sqrtPriceX96, getSqrtRatioAtTick(tx.tickLower), getSqrtRatioAtTick(tx.tickUpper));
    expect(s0).toBeCloseTo(0.2745, 3);
  });
});

describe("buildVolatileAllocRow sizes by the range (task_124)", () => {
  it("reproduces the reported transaction's numbers the fixed way", () => {
    const r = buildVolatileAllocRow(tx)!;
    expect(r.leg.zeroForOne).toBe(false); // USD₮0 → ETH
    // Before: swap 25 USD₮0, amount1Desired 24.25, amount0Desired 0.01287772 ETH.
    expect(Number(formatUnits(r.leg.swapAmountIn, 6))).toBeCloseTo(13.7, 0);
    expect(Number(formatUnits(r.leg.amount1Desired, 6))).toBeCloseTo(35.2, 0);
    expect(Number(formatUnits(r.leg.amount0Desired, 18))).toBeCloseTo(0.0071, 3);
  });

  it("puts ≥ 95% of the budget into the position, not 67%", () => {
    const s = simulate(tx);
    expect(s.deployed / tx.usd).toBeGreaterThanOrEqual(0.95);
    expect(s.L).toBeGreaterThanOrEqual(s.minLiquidity);
  });

  it("aims both sides at one L — neither is left over beyond dust and the buffer", () => {
    const r = buildVolatileAllocRow(tx)!;
    const sqrtA = getSqrtRatioAtTick(tx.tickLower);
    const sqrtB = getSqrtRatioAtTick(tx.tickUpper);
    const L = getLiquidityForAmounts(tx.sqrtPriceX96, sqrtA, sqrtB, r.lp0, r.lp1);
    const back = getAmountsForLiquidity(tx.sqrtPriceX96, sqrtA, sqrtB, L);
    // Re-deriving from the leg's own amounts returns them to within a few base units: L0 = L1.
    // L moves in steps of one USD₮0 base unit, i.e. ~1e8 wei of ETH on this range — a millionth of a cent.
    expect(r.lp0 - back.amount0).toBeLessThan(10n ** 9n);
    expect(r.lp1 - back.amount1).toBeLessThanOrEqual(2n);
    // What the row reports as deployed is what the position gets.
    expect(r.lpUsd / tx.usd).toBeGreaterThanOrEqual(0.95);
    expect(r.lpUsd / tx.usd).toBeLessThanOrEqual(0.97 + 1e-9);
  });

  it("the stranded side stays at the settle buffer instead of a third of the budget", () => {
    const s = simulate(tx);
    // Before the fix: 0.0084 ETH (≈ $15.75) left behind.
    const leftUsd = tx.price0! * Number(formatUnits(s.left0, 18));
    expect(leftUsd).toBeLessThan(0.05 * tx.usd);
  });

  it("holds ≥ 95% across prices in the range and range widths (spot model)", () => {
    const fails: string[] = [];
    for (const half of [600, 1800, 6000, 20_000]) {
      const lower = -201600 - half;
      const upper = -201600 + half;
      for (let f = 0.02; f < 0.99; f += 0.08) {
        const tick = Math.round(lower + (upper - lower) * f);
        for (const [idle0, idle1] of [
          [0n, 1_000_000_000n], // quote only
          [10n ** 18n, 0n], // ETH only
          [2n * 10n ** 17n, 500_000_000n], // mixed
        ] as const) {
          const sqrt = getSqrtRatioAtTick(tick);
          const price0 = (Number(sqrt) / 2 ** 96) ** 2 * 1e12; // the pool's own price, USD₮0 at $1
          const p = { ...tx, tickLower: lower, tickUpper: upper, sqrtPriceX96: sqrt, price0, usd: 100, idle0, idle1 };
          const s = simulate(p);
          if (!(s.deployed / p.usd >= 0.95) || s.L < s.minLiquidity) fails.push(`half ${half} tick ${tick} idle ${idle0}/${idle1}: ${s.deployed.toFixed(2)}`);
        }
      }
    }
    expect(fails).toEqual([]);
  });

  it("aims at the post-swap price when the pool's liquidity is known", () => {
    // A pool shallow enough that a $500 row's pre-swap moves the price 0.7% — inside the swap's 50 bps
    // sqrt-price limit, so the contract would take it. The spot-aimed leg mints on the side the swap
    // made scarce; the re-aimed one mints more.
    const thin = 10n ** 15n;
    const p = { ...tx, usd: 500, idle1: 1_000_000_000n };
    const naive = simulate(p, thin);
    const aimed = simulate({ ...p, poolLiquidity: thin }, thin);
    expect(aimed.deployed).toBeGreaterThan(naive.deployed);
    expect(aimed.deployed / p.usd).toBeGreaterThanOrEqual(0.95);
    expect(aimed.L).toBeGreaterThanOrEqual(aimed.minLiquidity);
  });
});
