import { describe, expect, it } from "vitest";
import { cumulativeFeeSteps } from "@/lib/charts/steps";

const pts = [
  { t: 1000, usd: 10 },
  { t: 2000, usd: 20 },
  { t: 3000, usd: 30 },
];

describe("cumulativeFeeSteps", () => {
  // The one assertion that pins "never smoothed": a step-after path is only M/H/V. An `L`, a `C` or a
  // `Q` would mean someone drew an accrual rate between two collects that was never measured.
  it("emits a step-after path with no line or curve commands", () => {
    const m = cumulativeFeeSteps(pts, { now: 4000 })!;
    expect(m.path).toMatch(/^M0,100( H[\d.]+ V[\d.]+)+$/);
    expect(m.path).not.toMatch(/[LlCcQqSsTtAa]/);
  });

  it("accumulates, so the series never decreases", () => {
    const m = cumulativeFeeSteps(pts, { now: 4000 })!;
    expect(m.max).toBe(60); // 10 + 20 + 30
    const ys = [...m.path.matchAll(/V([\d.]+)/g)].map((x) => Number(x[1]));
    for (let i = 1; i < ys.length; i++) expect(ys[i]).toBeLessThanOrEqual(ys[i - 1]); // y inverted
  });

  it("inverts y so the maximum sits at the top of the box", () => {
    const m = cumulativeFeeSteps(pts, { now: 4000 })!;
    expect(m.endLabel.yPct).toBe(0);
    expect(m.path.startsWith("M0,100")).toBe(true); // starts on the baseline
  });

  it("closes the area back to the baseline", () => {
    const m = cumulativeFeeSteps(pts, { now: 4000 })!;
    expect(m.area).toBe(`${m.path} H100 V100 Z`);
  });

  it("puts recenter marks on the same time domain as the path", () => {
    const m = cumulativeFeeSteps(pts, { now: 4000, recenters: [2000] })!;
    expect(m.marks).toEqual([{ xPct: 50 }]); // midpoint of [1000, 3000]
  });

  it("drops a recenter outside the fee window rather than clamping it to an edge", () => {
    const m = cumulativeFeeSteps(pts, { now: 4000, recenters: [10, 99_999] })!;
    expect(m.marks).toEqual([]);
  });

  it("extends to now with a final step for the unclaimed pot", () => {
    const m = cumulativeFeeSteps(pts, { now: 5000, unclaimedUsd: 40 })!;
    expect(m.max).toBe(100); // 60 collected + 40 unclaimed
    expect(m.t1).toBe(5000);
    expect(m.endLabel.usd).toBe(100);
    expect(m.points).toBe(4);
  });

  it("ignores an unclaimed pot that is zero, absent, or already in the past", () => {
    expect(cumulativeFeeSteps(pts, { now: 5000, unclaimedUsd: 0 })!.max).toBe(60);
    expect(cumulativeFeeSteps(pts, { now: 5000 })!.max).toBe(60);
    // `now` before the last collect would run the axis backwards.
    expect(cumulativeFeeSteps(pts, { now: 2500, unclaimedUsd: 40 })!.t1).toBe(3000);
  });

  it("refuses fewer than two usable points — one collect is a number, not a trend", () => {
    expect(cumulativeFeeSteps([{ t: 1000, usd: 10 }], { now: 2000 })).toBeNull();
    expect(cumulativeFeeSteps([], { now: 2000 })).toBeNull();
  });

  it("refuses a zero-width time domain", () => {
    expect(cumulativeFeeSteps([{ t: 1000, usd: 5 }, { t: 1000, usd: 5 }], { now: 2000 })).toBeNull();
  });

  it("refuses a non-positive total", () => {
    expect(cumulativeFeeSteps([{ t: 1000, usd: 0 }, { t: 2000, usd: 0 }], { now: 3000 })).toBeNull();
  });

  it("filters non-finite and epoch-dated points before counting them", () => {
    const dirty = [{ t: NaN, usd: 5 }, { t: 1000, usd: NaN }, { t: 0, usd: 5 }, { t: 2000, usd: 5 }];
    expect(cumulativeFeeSteps(dirty, { now: 3000 })).toBeNull(); // only one point survives
  });

  it("never emits NaN into the path", () => {
    const m = cumulativeFeeSteps([{ t: 1000, usd: 1 }, { t: 2000, usd: 2 }], { now: 3000 })!;
    expect(m.path).not.toContain("NaN");
    expect(m.area).not.toContain("NaN");
  });
});
