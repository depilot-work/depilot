import { describe, expect, it } from "vitest";
import { positionView } from "@/test/fixtures";
import type { Address } from "viem";
import type { PositionView } from "@/lib/types";
import { avgDailyFees, feeAprFromDaily, feeAprPct, idleUsd, poolSharePct, positionsTvl } from "@/lib/valuation";

const A = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as Address;
const B = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as Address;
// A = 6-decimal stable (USDC-like), B = 18-decimal stable (DAI-like).
const get = (a: Address) => ({ decimals: a === A ? 6 : 18 });

function pos(p: Partial<PositionView> & Pick<PositionView, "amount0" | "amount1">): PositionView {
  // Valuation only reads amounts + decimals, so the range and price are deliberately inert. (The salt
  // used to be "0x0", which is not a valid bytes32 — the shared fixture's is.)
  return positionView({
    key: { currency0: A, currency1: B, fee: 0, tickSpacing: 0, hooks: A } as PositionView["key"],
    tickLower: 0,
    tickUpper: 0,
    liquidity: 0n,
    sqrtPriceX96: 0n,
    ...p,
  });
}

describe("idleUsd", () => {
  it("sums per-token idle across mixed decimals", () => {
    // 1_000000 (6dp) = $1 ; 2_000000000000000000 (18dp) = $2
    expect(idleUsd([A, B], [1_000000n, 2_000000000000000000n], get)).toBeCloseTo(3);
  });
  it("treats a missing balance as zero", () => {
    expect(idleUsd([A, B], [1_000000n], get)).toBeCloseTo(1);
  });
  it("returns 0 for undefined inputs", () => {
    expect(idleUsd(undefined, [1n], get)).toBe(0);
    expect(idleUsd([A], undefined, get)).toBe(0);
  });
  it("returns 0 for empty token list", () => {
    expect(idleUsd([], [], get)).toBe(0);
  });
});

describe("positionsTvl", () => {
  it("sums both legs across positions", () => {
    const positions = [
      pos({ amount0: 1_000000n, amount1: 1_000000000000000000n }), // $1 + $1
      pos({ amount0: 5_000000n, amount1: 0n }), // $5
    ];
    expect(positionsTvl(positions, get)).toBeCloseTo(7);
  });
  it("returns 0 for undefined", () => {
    expect(positionsTvl(undefined, get)).toBe(0);
  });
});

describe("avgDailyFees", () => {
  it("averages the daily fees", () => {
    expect(avgDailyFees([{ feesUsd: 10 }, { feesUsd: 20 }, { feesUsd: 30 }])).toBe(20);
  });
  it("returns 0 for empty or undefined", () => {
    expect(avgDailyFees([])).toBe(0);
    expect(avgDailyFees(undefined)).toBe(0);
  });
});

describe("feeAprPct", () => {
  it("annualises average daily fees over TVL", () => {
    // avg 1/day over 100 TVL → 1/100 * 365 * 100 = 365%
    expect(feeAprPct([{ feesUsd: 1 }], 100)).toBeCloseTo(365);
  });
  it("is undefined when TVL is non-positive", () => {
    expect(feeAprPct([{ feesUsd: 1 }], 0)).toBeUndefined();
    expect(feeAprPct([{ feesUsd: 1 }], -5)).toBeUndefined();
  });

  // Regression: this file used to hold a second copy of the formula without the isFinite guard, so a
  // NaN fee figure from the subgraph reached the position card and rendered "NaN% APR".
  it("is undefined when the fee figure is not finite", () => {
    expect(feeAprPct([{ feesUsd: NaN }], 100)).toBeUndefined();
    expect(feeAprPct([{ feesUsd: Infinity }], 100)).toBeUndefined();
    expect(feeAprPct([{ feesUsd: 1 }, { feesUsd: NaN }], 100)).toBeUndefined();
  });
});

describe("feeAprFromDaily — the shared primitive", () => {
  it("annualises a daily fee figure over TVL", () => {
    expect(feeAprFromDaily(1, 100)).toBeCloseTo(365);
  });
  it("is undefined on absent, zero or negative TVL", () => {
    expect(feeAprFromDaily(1, undefined)).toBeUndefined();
    expect(feeAprFromDaily(1, 0)).toBeUndefined();
    expect(feeAprFromDaily(1, -1)).toBeUndefined();
  });
  it("is undefined on a non-finite fee figure", () => {
    expect(feeAprFromDaily(NaN, 100)).toBeUndefined();
    expect(feeAprFromDaily(Infinity, 100)).toBeUndefined();
  });
  it("is the same function the discovery modules import as feeAprPct", async () => {
    const { feeAprPct: fromPools } = await import("@/lib/data/pools");
    expect(fromPools).toBe(feeAprFromDaily);
  });
});

describe("poolSharePct — share of the pool's ACTIVE liquidity", () => {
  it("divides our liquidity by the pool's", () => {
    expect(poolSharePct(25n, 100n, true)).toBeCloseTo(25);
    expect(poolSharePct(1n, 3n, true)).toBeCloseTo(33.3333, 3);
  });

  it("is 100% when the position is the whole active liquidity", () => {
    expect(poolSharePct(100n, 100n, true)).toBe(100);
  });

  it("refuses to answer out of range rather than reporting 0", () => {
    // Out of range the position contributes nothing to the active liquidity, so there is no share —
    // 0% would read as "you own a negligible slice of it", which is a different claim.
    expect(poolSharePct(50n, 100n, false)).toBeUndefined();
  });

  it("refuses to answer when the pool's liquidity was never read", () => {
    expect(poolSharePct(50n, undefined, true)).toBeUndefined();
    expect(poolSharePct(50n, 0n, true)).toBeUndefined();
  });

  it("returns 0 for an empty position, which is a real answer", () => {
    expect(poolSharePct(0n, 100n, true)).toBe(0);
  });

  it("keeps precision far above 2^53, where Number() division would lose bits", () => {
    // 1% of a pool whose liquidity needs ~90 bits. Naive Number(a)/Number(b) drifts here.
    const pool = 10n ** 27n;
    expect(poolSharePct(pool / 100n, pool, true)).toBeCloseTo(1, 9);
  });

  it("does not round a tiny but real share down to zero", () => {
    // One part in ten million — still a fee-earning position, must not collapse to 0.
    const pct = poolSharePct(1n, 10_000_000n, true);
    expect(pct).toBeGreaterThan(0);
    expect(pct).toBeCloseTo(0.00001, 9);
  });

  it("caps at 100% when the two liquidity reads disagree", () => {
    // The position's L and the pool's are read from the same lens call, but a stale or racing read
    // could put ours ahead. Above 100% is impossible, so clamp rather than render nonsense.
    expect(poolSharePct(150n, 100n, true)).toBe(100);
  });
});
