import { describe, expect, it } from "vitest";
import { decideMove, decideRecenter, decideReinvest, gainRun, gasUsdToday, opsToday, ticksOutside } from "./autopilot.decide.js";

const H = 3_600_000;
const NOW = 1_800_000_000_000;

const RC = { dwellMin: 45, hysteresisFrac: 0.1, cooldownHours: 4, maxPerPositionPerDay: 3, horizonDays: 3, gasCoverMultiple: 2, noAprValueMultiple: 50 };
// Range [0, 600): 60 ticks of margin. Out by 100 above, out for an hour, $1000 at 40% vs $0.05 gas.
const out = { tick: 699, tickLower: 0, tickUpper: 600, valueUsd: 1000, aprPct: 40, gasUsd: 0.05, outSince: NOW - H, recenters: [], now: NOW };

describe("decideRecenter", () => {
  it("recenters a position out past the margin for longer than the dwell", () => {
    expect(decideRecenter(out, RC).action).toBe("recenter");
  });
  it("holds in range, including the lower edge (tickLower is inside, tickUpper is not)", () => {
    expect(decideRecenter({ ...out, tick: 0 }, RC)).toMatchObject({ action: "hold", reason: "in range" });
    expect(ticksOutside(600, 0, 600)).toBe(1);
  });
  it("holds inside the hysteresis margin", () => {
    expect(decideRecenter({ ...out, tick: 640 }, RC).reason).toMatch(/margin/);
  });
  it("holds a position that has just left, and one out for less than the dwell", () => {
    expect(decideRecenter({ ...out, outSince: undefined }, RC).reason).toBe("just left the range");
    expect(decideRecenter({ ...out, outSince: NOW - 10 * 60_000 }, RC).reason).toMatch(/waiting 45/);
  });
  it("respects the cooldown and the daily count", () => {
    expect(decideRecenter({ ...out, recenters: [NOW - 2 * H] }, RC).reason).toMatch(/cooldown/);
    const three = [NOW - 23 * H, NOW - 15 * H, NOW - 5 * H];
    expect(decideRecenter({ ...out, recenters: three }, RC).reason).toMatch(/daily limit/);
  });
  it("holds when the fees over the horizon do not pay for the gas", () => {
    // $1000 × 40% × 3/365 ≈ $3.29 < 2 × $5
    expect(decideRecenter({ ...out, gasUsd: 5 }, RC).reason).toMatch(/do not cover/);
  });
  it("without an APR, needs the position to dwarf the gas", () => {
    expect(decideRecenter({ ...out, aprPct: undefined }, RC).action).toBe("recenter");
    expect(decideRecenter({ ...out, aprPct: undefined, gasUsd: 30 }, RC).reason).toMatch(/not scored/);
  });
  it("refuses to weigh without a value or a gas price", () => {
    expect(decideRecenter({ ...out, valueUsd: undefined }, RC).action).toBe("hold");
  });
});

describe("decideReinvest", () => {
  const R = { feesOverGasMultiple: 5, cooldownHours: 24 };
  it("reinvests fees worth five times the gas", () => {
    expect(decideReinvest({ feesUsd: 1, gasUsd: 0.1, now: NOW }, R).action).toBe("reinvest");
  });
  it("holds small fees, a recent reinvest, unknown inputs", () => {
    expect(decideReinvest({ feesUsd: 0.3, gasUsd: 0.1, now: NOW }, R).action).toBe("hold");
    expect(decideReinvest({ feesUsd: 1, gasUsd: 0.1, lastAt: NOW - H, now: NOW }, R).action).toBe("hold");
    expect(decideReinvest({ feesUsd: undefined, gasUsd: 0.1, now: NOW }, R).action).toBe("hold");
  });
});

describe("decideMove", () => {
  const M = { minGainPts: 5, samplesRequired: 3, horizonDays: 7, costCoverMultiple: 3, cooldownDays: 5, impactFrac: 0.001 };
  const s = (t: number, a: number, b: number) => ({ t, aprs: { "0xa": a, "0xb": b } });
  const samples = [s(NOW - 40 * H, 10, 30), s(NOW - 20 * H, 12, 28), s(NOW, 11, 31)];
  const base = { fromPoolId: "0xA", toPoolId: "0xB", valueUsd: 5000, gasUsd: 0.2, swapFeePips: 500, samples, now: NOW };

  it("moves when every one of the last samples shows the gain and it pays for itself", () => {
    // weakest +16 pts: $5000 × 16% × 7/365 ≈ $15.3 vs cost 0.2 + 5000×0.5×0.0015 = $3.95 → 3× = $11.85
    expect(decideMove(base, M).action).toBe("move");
  });
  it("waits for enough samples", () => {
    expect(decideMove({ ...base, samples: samples.slice(1) }, M).reason).toMatch(/2\/3 APR samples/);
  });
  it("one weak sample is enough to hold", () => {
    expect(decideMove({ ...base, samples: [...samples.slice(0, 2), s(NOW, 11, 14)] }, M).reason).toMatch(/under 5/);
  });
  it("a sample that missed a pool breaks the run", () => {
    expect(gainRun([s(NOW - 20 * H, 1, 9), { t: NOW - 10 * H, aprs: { "0xa": 1 } }, s(NOW, 1, 9)], "0xa", "0xb")).toEqual([8]);
  });
  it("holds when the gain does not cover the cost", () => {
    expect(decideMove({ ...base, valueUsd: 500, gasUsd: 3 }, M).reason).toMatch(/under 3× cost/);
  });
  it("cooldowns: the position for days, the manager for one", () => {
    expect(decideMove({ ...base, positionMovedAt: NOW - 48 * H }, M).reason).toMatch(/cooldown 5 d/);
    expect(decideMove({ ...base, managerMovedAt: NOW - 3 * H }, M).reason).toMatch(/last 24 h/);
  });
});

describe("budgets", () => {
  it("count only the last 24 hours", () => {
    expect(opsToday([NOW - 25 * H, NOW - H, NOW], NOW)).toBe(2);
    expect(gasUsdToday([{ t: NOW - 30 * H, usd: 9 }, { t: NOW - H, usd: 1.5 }], NOW)).toBe(1.5);
  });
});

// task_198: Arbitrum's gateway froze; four bit-equal samples confirmed two live moves.
describe("decideMove on a frozen gateway", () => {
  const M = { minGainPts: 5, samplesRequired: 3, horizonDays: 7, costCoverMultiple: 3, cooldownDays: 5, impactFrac: 0.001 };
  const frozen = (t: number) => ({ t, aprs: { "0xa": 10, "0xb": 185.14 } });
  const base = { fromPoolId: "0xA", toPoolId: "0xB", valueUsd: 5000, gasUsd: 0.2, swapFeePips: 500, now: NOW };

  it("three bit-equal samples are one confirmation", () => {
    expect(gainRun([frozen(NOW - 40 * H), frozen(NOW - 20 * H), frozen(NOW)], "0xa", "0xb")).toHaveLength(1);
  });
  it("holds, naming the frozen data, instead of moving", () => {
    const d = decideMove({ ...base, samples: [frozen(NOW - 60 * H), frozen(NOW - 40 * H), frozen(NOW - 20 * H), frozen(NOW)] }, M);
    expect(d.action).toBe("hold");
    expect(d.reason).toMatch(/gateway data from .* 4 identical APR samples, 1\/3 distinct/);
    expect(d.reason).not.toMatch(/samples for both pools so far/);
  });
  it("an equal pair inside an otherwise moving series counts once", () => {
    const s = (t: number, a: number, b: number) => ({ t, aprs: { "0xa": a, "0xb": b } });
    const samples = [s(NOW - 60 * H, 10, 30), s(NOW - 40 * H, 12, 28), s(NOW - 20 * H, 12, 28), s(NOW, 11, 31)];
    expect(gainRun(samples, "0xa", "0xb")).toEqual([20, 16, 20]);
    expect(decideMove({ ...base, samples }, M).action).toBe("move");
  });
});
