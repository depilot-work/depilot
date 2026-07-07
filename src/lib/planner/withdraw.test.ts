import { describe, it, expect } from "vitest";
import { planWithdrawPositions, planWithdrawSimple, planCloseAll, otherToStable, valueInRequested, sumSide, WITHDRAW_HAIRCUT_BPS, type WithdrawToParams } from "./withdraw";
import type { PositionView, PoolKey } from "@/lib/types";

const dec = (a: `0x${string}`) => (a.toLowerCase() === "0x6b175474e89094c44da98b954eedeac495271d0f" ? 18 : 6);
const SALT2 = "0xabc0000000000000000000000000000000000000000000000000000000000002" as const;

const ZERO = "0x0000000000000000000000000000000000000000" as const;
const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" as const;
const USDT = "0xdAC17F958D2ee523a2206206994597C13D831ec7" as const;
const DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F" as const;
const RECIP = "0x1111111111111111111111111111111111111111" as const;
const SALT = "0xabc0000000000000000000000000000000000000000000000000000000000001" as const;

const k: PoolKey = { currency0: USDC, currency1: USDT, fee: 100, tickSpacing: 1, hooks: ZERO };
const pos = (over: Partial<PositionView> = {}): PositionView => ({
  salt: SALT,
  key: k,
  tickLower: -10,
  tickUpper: 10,
  liquidity: 1_000_000n,
  openedAt: 0n,
  sqrtPriceX96: 1n << 96n,
  amount0: 1_000_000_000n, // 1000 USDC (6dp)
  amount1: 500_000_000n, //  500 USDT (6dp)
  fees0: 0n,
  fees1: 0n,
  ...over,
});

describe("planWithdrawSimple — errors", () => {
  it("rejects a stable not in the pair", () => {
    const { params, error } = planWithdrawSimple({ position: pos(), requestedStable: DAI, amount: 1n, recipient: RECIP });
    expect(params).toBeUndefined();
    expect(error).toMatch(/not in this position/i);
  });

  it("rejects when the requested side holds nothing", () => {
    const { error } = planWithdrawSimple({ position: pos({ amount0: 0n }), requestedStable: USDC, amount: 1n, recipient: RECIP });
    expect(error).toMatch(/holds none/i);
  });

  it("rejects amount over the side principal", () => {
    const { error } = planWithdrawSimple({ position: pos(), requestedStable: USDC, amount: 1_000_000_001n, recipient: RECIP });
    expect(error).toMatch(/exceeds/i);
  });

  it("rejects a position with no liquidity", () => {
    const { error } = planWithdrawSimple({ position: pos({ liquidity: 0n }), requestedStable: USDC, amount: 1n, recipient: RECIP });
    expect(error).toMatch(/no liquidity/i);
  });
});

describe("planWithdrawSimple — sizing", () => {
  it("sizes liquidityToPull = ceil(amount*L/sideTotal) * (1+bufferBps), default 1%", () => {
    const { params } = planWithdrawSimple({ position: pos(), requestedStable: USDC, amount: 500_000_000n, recipient: RECIP });
    // ceil(500e6 * 1e6 / 1000e6)=500000 ; *10100/10000 = 505000
    expect(params?.pulls[0].liquidityToPull).toBe(505_000n);
    expect(params?.pulls[0].poolId).toBe(SALT);
    expect(params?.swaps).toEqual([]);
    expect(params?.reinvestRemainder).toBe(false);
    expect(params?.recipient).toBe(RECIP);
  });

  it("caps liquidityToPull at the position's total liquidity", () => {
    const { params } = planWithdrawSimple({ position: pos(), requestedStable: USDC, amount: 1_000_000_000n, recipient: RECIP });
    expect(params?.pulls[0].liquidityToPull).toBe(1_000_000n); // would be 1.01M, capped
  });

  it("selects currency1 when the requested stable is side 1", () => {
    const { params } = planWithdrawSimple({ position: pos(), requestedStable: USDT, amount: 250_000_000n, recipient: RECIP });
    // sideTotal=500e6 → ceil(250e6*1e6/500e6)=500000 → *1.01 = 505000
    expect(params?.pulls[0].liquidityToPull).toBe(505_000n);
    expect(params?.requestedStable).toBe(USDT);
  });

  it("respects a custom bufferBps", () => {
    const { params } = planWithdrawSimple({ position: pos(), requestedStable: USDC, amount: 100_000_000n, recipient: RECIP, bufferBps: 0 });
    // ceil(100e6*1e6/1000e6)=100000 ; *10000/10000 = 100000 (no buffer)
    expect(params?.pulls[0].liquidityToPull).toBe(100_000n);
  });
});

describe("planWithdrawPositions — balanced multi-position + swap", () => {
  // pos() value as USDC = 1000 (USDC side) + 500 (USDT side @ $1) = 1500e6.
  it("one position: pulls liquidity + swaps the other side into the requested stable", () => {
    const { params, error } = planWithdrawPositions({
      positions: [pos()],
      requestedStable: USDC,
      amount: 300_000_000n,
      recipient: RECIP,
      dec,
    });
    expect(error).toBeUndefined();
    expect(params?.pulls.length).toBe(1);
    expect(params?.pulls[0].poolId).toBe(SALT);
    expect(params?.swaps.length).toBe(1);
    // other side is currency1 (USDT) → sell token1 for token0 → zeroForOne=false; exact-in (negative).
    expect(params?.swaps[0].zeroForOne).toBe(false);
    expect(params!.swaps[0].amountSpecified).toBeLessThan(0n);
    expect(params?.amount).toBe(300_000_000n);
  });

  it("requested = currency1 (USDT) → swaps token0→token1 (zeroForOne)", () => {
    const { params } = planWithdrawPositions({ positions: [pos()], requestedStable: USDT, amount: 100_000_000n, recipient: RECIP, dec });
    expect(params?.swaps[0].zeroForOne).toBe(true);
  });

  it("spans multiple positions, largest first", () => {
    const small = pos({ salt: SALT2, amount0: 100_000_000n, amount1: 100_000_000n }); // value 200e6
    // total USDC value = 1500e6 (large) + 200e6 (small) = 1700e6; ask 1600e6 → both pulled
    const { params, error } = planWithdrawPositions({
      positions: [small, pos()],
      requestedStable: USDC,
      amount: 1_600_000_000n,
      recipient: RECIP,
      dec,
    });
    expect(error).toBeUndefined();
    expect(params?.pulls.length).toBe(2);
    expect(params?.pulls[0].poolId).toBe(SALT); // largest first
  });

  it("amount beyond total position value → error", () => {
    const { params, error } = planWithdrawPositions({ positions: [pos()], requestedStable: USDC, amount: 2_000_000_000n, recipient: RECIP, dec });
    expect(params).toBeUndefined();
    expect(error).toMatch(/exceeds/i);
  });

  it("no position holds the stable → error", () => {
    const { error } = planWithdrawPositions({ positions: [pos()], requestedStable: DAI, amount: 10n, recipient: RECIP, dec });
    expect(error).toMatch(/no open position/i);
  });
});

// Estimate the requested-stable actually delivered by a plan, given a worst-case per-swap loss (bps):
// for each pull, the freed requested side is delivered 1:1 and the freed other side is swapped at
// (1 − lossBps). Conservative lower bound on `got`. (All tokens here are 6dp, so $1-par == raw.)
function estimateDelivered(
  params: WithdrawToParams,
  positions: readonly PositionView[],
  requested: `0x${string}`,
  lossBps: number,
): bigint {
  const req = requested.toLowerCase();
  let got = 0n;
  for (const pull of params.pulls) {
    const p = positions.find((x) => x.salt === pull.poolId)!;
    const sIs0 = p.key.currency0.toLowerCase() === req;
    const sSide = sIs0 ? p.amount0 : p.amount1;
    const other = sIs0 ? p.amount1 : p.amount0;
    const liq = pull.liquidityToPull;
    const freedS = (sSide * liq) / p.liquidity;
    const freedOther = (other * liq) / p.liquidity;
    const proceeds = (freedOther * BigInt(10_000 - lossBps)) / 10_000n;
    got += freedS + proceeds;
  }
  return got;
}

describe("planWithdrawPositions — haircut makes full drains deliverable (no AmountNotDelivered)", () => {
  // Mirrors the live revert: an amount that fully drains the largest position (liq caps at L, no
  // over-pull room) then partially pulls the next. With the other side valued at a haircut, even at
  // the worst-case swap loss the freed sides still clear the requested amount.
  const big = pos({ salt: SALT, amount0: 1_500_000_000n, amount1: 1_500_000_000n, liquidity: 1_000_000n }); // value ≈ 2994
  const small = pos({ salt: SALT2, amount0: 500_000_000n, amount1: 500_000_000n, liquidity: 500_000n }); // value ≈ 998
  const AMOUNT = 3_500_000_000n; // drains `big` fully, then ~506 of `small`

  it("plans both pulls, largest first, draining the largest fully", () => {
    const { params, error } = planWithdrawPositions({ positions: [small, big], requestedStable: USDT, amount: AMOUNT, recipient: RECIP, dec });
    expect(error).toBeUndefined();
    expect(params?.pulls.length).toBe(2);
    expect(params?.pulls[0].poolId).toBe(SALT); // largest first
    expect(params?.pulls[0].liquidityToPull).toBe(1_000_000n); // fully drained (capped at L)
    expect(params?.pulls[1].liquidityToPull).toBeLessThan(500_000n); // partial
  });

  it("delivers ≥ the requested amount even at the worst-case swap loss (haircut)", () => {
    const { params } = planWithdrawPositions({ positions: [small, big], requestedStable: USDT, amount: AMOUNT, recipient: RECIP, dec });
    // At a loss equal to the full haircut (the break-even bound), Σ got ≥ amount — so any realistic
    // loss (slippage + fee < haircut) delivers strictly more. This is the anti-revert guarantee.
    expect(estimateDelivered(params!, [small, big], USDT, WITHDRAW_HAIRCUT_BPS)).toBeGreaterThanOrEqual(AMOUNT);
  });

  it("MAX (total haircut-discounted value) is fully withdrawable", () => {
    // Available shown to the user = Σ valueInS (with haircut). Withdrawing exactly that must not revert.
    const max = 2_994_000_000n + 998_000_000n; // big.valueInS + small.valueInS at 40bps haircut
    const { params, error } = planWithdrawPositions({ positions: [small, big], requestedStable: USDT, amount: max, recipient: RECIP, dec });
    expect(error).toBeUndefined();
    expect(estimateDelivered(params!, [small, big], USDT, WITHDRAW_HAIRCUT_BPS)).toBeGreaterThanOrEqual(max);
  });
});

describe("otherToStable (value the other side at the live price)", () => {
  const Q96 = 1n << 96n;
  it("price 1:1 → identity", () => {
    expect(otherToStable(1_000_000n, Q96, true)).toBe(1_000_000n);
    expect(otherToStable(1_000_000n, Q96, false)).toBe(1_000_000n);
  });
  it("S=currency0: divides by price (token1→token0)", () => {
    // sqrtP = 2·Q96 ⇒ price = 4 ⇒ token0_out = other/4
    expect(otherToStable(1_000_000n, 2n * Q96, true)).toBe(250_000n);
  });
  it("S=currency1: multiplies by price (token0→token1)", () => {
    expect(otherToStable(1_000_000n, 2n * Q96, false)).toBe(4_000_000n);
  });
  it("zero price → 1:1 fallback", () => {
    expect(otherToStable(123n, 0n, true)).toBe(123n);
  });
});

describe("planCloseAll", () => {
  it("pulls every position fully (no swaps) and delivers the requested side total", () => {
    const small = pos({ salt: SALT2, amount0: 100_000_000n, amount1: 100_000_000n, liquidity: 500_000n });
    const { params, error } = planCloseAll({ positions: [pos(), small], requestedStable: USDC, recipient: RECIP });
    expect(error).toBeUndefined();
    expect(params?.pulls.length).toBe(2);
    expect(params?.pulls[0].liquidityToPull).toBe(1_000_000n); // full liquidity
    expect(params?.pulls[1].liquidityToPull).toBe(500_000n);
    expect(params?.swaps).toEqual([]);
    expect(params?.amount).toBe(1_100_000_000n); // 1000e6 + 100e6 USDC side
  });

  it("errors when no position holds the requested stable", () => {
    const { error } = planCloseAll({ positions: [pos()], requestedStable: DAI, recipient: RECIP });
    expect(error).toMatch(/no position holds/i);
  });

  it("errors when there are no positions", () => {
    const { error } = planCloseAll({ positions: [], requestedStable: USDC, recipient: RECIP });
    expect(error).toMatch(/no open positions/i);
  });
});

describe("sumSide", () => {
  it("sums the matching side across positions (USDC=currency0, USDT=currency1)", () => {
    const ps = [pos(), pos({ salt: SALT2, amount0: 250_000_000n, amount1: 100_000_000n })];
    expect(sumSide(ps, USDC)).toBe(1_250_000_000n); // 1000 + 250
    expect(sumSide(ps, USDT)).toBe(600_000_000n); //  500 + 100
  });
  it("returns 0 for a stable not in any pair", () => {
    expect(sumSide([pos()], DAI)).toBe(0n);
  });
});

describe("valueInRequested", () => {
  it("requested side at par + haircut-discounted other side (1:1 price)", () => {
    // sqrtPriceX96 = 2^96 → other side values 1:1; haircut = 40bps.
    const v = valueInRequested([pos()], USDC); // 1000 USDC + haircut(500 USDT)
    expect(v).toBe(1_000_000_000n + (500_000_000n * (10_000n - BigInt(WITHDRAW_HAIRCUT_BPS))) / 10_000n);
  });
  it("returns 0 when requested is undefined", () => {
    expect(valueInRequested([pos()], undefined)).toBe(0n);
  });
});
