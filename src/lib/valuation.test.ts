import { describe, expect, it } from "vitest";
import { positionView } from "@/test/fixtures";
import type { Address } from "viem";
import type { PositionView } from "@/lib/types";
import { avgDailyFees, feeAprFromDaily, feeAprLast24h, feeAprPct, feeAprWindowAvg, idleUsd, poolSharePct, positionsTvl, unpricedTokens, withPoolSpotPrices } from "@/lib/valuation";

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

// task_078: with a price lookup, a token the lookup does not know is an unknown value — not $0.
describe("an unpriced token (task_078)", () => {
  const priced = (a: Address) => (a === A ? 1 : undefined); // A is priced at $1, B is unknown

  it("adds nothing to the sums instead of a silent zero, and is named as left out", () => {
    const positions = [pos({ amount0: 5_000000n, amount1: 7_000000000000000000n })];
    expect(positionsTvl(positions, get, priced)).toBeCloseTo(5); // the B leg is not $0 — it is absent
    expect(idleUsd([A, B], [1_000000n, 3_000000000000000000n], get, priced)).toBeCloseTo(1);
    expect(unpricedTokens([A, B], [1_000000n, 3_000000000000000000n], positions, priced)).toEqual([B]);
  });

  it("is not reported when it holds nothing — a zero balance changes no number", () => {
    expect(unpricedTokens([A, B], [1_000000n, 0n], [pos({ amount0: 1n, amount1: 0n })], priced)).toEqual([]);
  });

  it("is never reported under the $1-par model, which prices everything by definition", () => {
    expect(unpricedTokens([A, B], [1n, 1n], undefined)).toEqual([]);
  });

  it("is priced through its pool when the other leg is known — the second source, finally wired", () => {
    // Pool A/B at sqrtPriceX96 for 1 A (6dp) = 2 B (18dp): ratio c1/c0 raw = 2e12, sqrt = ~1.414e6,
    // × 2^96. So B = A / 2 in human terms = $0.50 with A at $1.
    const sqrt = BigInt(Math.round(Math.sqrt(2e12) * 2 ** 48)) * 2n ** 48n;
    const p = withPoolSpotPrices(priced, [pos({ amount0: 1n, amount1: 1n, sqrtPriceX96: sqrt })], get);
    expect(p(A)).toBe(1);
    expect(p(B)).toBeCloseTo(0.5, 6);
    // A pool whose price was never read anchors nothing, and both legs unknown derive nothing.
    expect(withPoolSpotPrices(priced, [pos({ amount0: 1n, amount1: 1n, sqrtPriceX96: 0n })], get)(B)).toBeUndefined();
    expect(withPoolSpotPrices(() => undefined, [pos({ amount0: 1n, amount1: 1n, sqrtPriceX96: sqrt })], get)(B)).toBeUndefined();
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

describe("feeAprLast24h — the last complete day by the index's clock (task_121)", () => {
  const D = 1_789_776_000; // 2026-09-19 00:00Z
  const TVL = 100_000;
  // Newest first, as the subgraph answers: 19th (partial when the index froze), 18th, 17th.
  const days = [
    { date: D, feesUsd: 0.64 },
    { date: D - 86_400, feesUsd: 1.04 },
    { date: D - 2 * 86_400, feesUsd: 1.1 },
  ];

  it("on a frozen index yesterday's row is partial: reaches to the day before", () => {
    // Index stopped at 09:49 on the 19th; the 19th row covers ten hours.
    expect(feeAprLast24h(days, TVL, D + 9 * 3600 + 49 * 60)).toBeCloseTo(feeAprFromDaily(1.04, TVL)!, 9);
  });

  it("on a live index the newest row is today and still filling: the day before is complete", () => {
    expect(feeAprLast24h(days, TVL, D + 86_400 + 9 * 3600)).toBeCloseTo(feeAprFromDaily(0.64, TVL)!, 9);
  });

  it("falls back to the only row when no day has completed", () => {
    expect(feeAprLast24h([{ date: D, feesUsd: 0.64 }], TVL, D + 3600)).toBeCloseTo(feeAprFromDaily(0.64, TVL)!, 9);
  });

  it("keeps the positional rule for rows without dates", () => {
    expect(feeAprLast24h([{ feesUsd: 5 }, { feesUsd: 7 }], TVL)).toBeCloseTo(feeAprFromDaily(7, TVL)!, 9);
    expect(feeAprLast24h([{ feesUsd: 5 }], TVL)).toBeCloseTo(feeAprFromDaily(5, TVL)!, 9);
    expect(feeAprLast24h([], TVL)).toBeUndefined();
  });
});

// task_156: the index writes no row for a day without a swap, so rows are not days. USDC/USD₮0 fee 50
// on Unichain had not traded since 2025-08-12; on 2026-10-01 its "last 14 rows" were July–August 2025.
describe("pool APR by calendar days, not rows (task_156)", () => {
  const DAY = 86_400;
  const NOW = 1_790_812_683; // 2026-10-01 02:38:03Z — the fresh index's clock
  const TODAY = Math.floor(NOW / DAY) * DAY;
  const TVL = 1_042;
  const yearAgo = TODAY - 415 * DAY; // 2025-08-12
  const quiet = Array.from({ length: 14 }, (_, i) => ({ date: yearAgo - i * DAY, feesUsd: 2 }));

  it("a pool quiet for a year pays 0 on both figures, over a full 14-day window", () => {
    expect(feeAprLast24h(quiet, TVL, NOW)).toBe(0);
    expect(feeAprWindowAvg(quiet, TVL, NOW)).toEqual({ pct: 0, windowDays: 14 });
  });

  it("a day missing before the newest complete row means the last day paid nothing", () => {
    // Newest row two days back: yesterday had no row.
    expect(feeAprLast24h([{ date: TODAY - 2 * DAY, feesUsd: 5 }], TVL, NOW)).toBe(0);
    // Yesterday's row is the last complete day, as before.
    expect(feeAprLast24h([{ date: TODAY - DAY, feesUsd: 5 }], TVL, NOW)).toBeCloseTo(feeAprFromDaily(5, TVL)!, 9);
    // No TVL to divide by stays "no number", not 0.
    expect(feeAprLast24h(quiet, 0, NOW)).toBeUndefined();
  });

  it("a 3-day hole in the window is three zero days: the mean divides by 14, not 11", () => {
    // 14 rows asked for, 14 returned: today and the 10 days before it, then a hole of three, then
    // three rows from before the window that must not count.
    const rows = [
      ...Array.from({ length: 11 }, (_, i) => ({ date: TODAY - i * DAY, feesUsd: 14 })),
      ...Array.from({ length: 3 }, (_, i) => ({ date: TODAY - (14 + i) * DAY, feesUsd: 1_000 })),
    ];
    const avg = feeAprWindowAvg(rows, TVL, NOW)!;
    expect(avg.windowDays).toBe(14);
    expect(avg.pct).toBeCloseTo(feeAprFromDaily((11 * 14) / 14, TVL)!, 9);
  });

  it("a pool younger than the window is averaged over the days it has existed", () => {
    // Fewer rows than asked for: the oldest is the pool's first day. Five days old, a quiet day inside.
    const rows = [0, 1, 3, 4].map((i) => ({ date: TODAY - i * DAY, feesUsd: 10 }));
    expect(feeAprWindowAvg(rows, TVL, NOW)).toEqual({ pct: feeAprFromDaily(40 / 5, TVL), windowDays: 5 });
  });

  it("keeps the row-mean for rows without dates, and says nothing without rows", () => {
    expect(feeAprWindowAvg([{ feesUsd: 1 }, { feesUsd: 3 }], 365)).toEqual({ pct: feeAprPct([{ feesUsd: 1 }, { feesUsd: 3 }], 365), windowDays: 2 });
    expect(feeAprWindowAvg([], TVL, NOW)).toBeUndefined();
  });
});
