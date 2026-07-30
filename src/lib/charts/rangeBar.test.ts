import { describe, expect, it } from "vitest";
import { rangeBar } from "@/lib/charts/rangeBar";

// A stable-ish range, wide enough that the 18% pad is a whole number of ticks.
const LOWER = -1000;
const UPPER = 1000;
const base = { tickLower: LOWER, tickUpper: UPPER };

describe("rangeBar — one scale for band and marker", () => {
  // The regression that motivated this module: the old bar drew the band at a hardcoded left:8% and
  // placed the marker with a different formula whose domain was the range itself, so at the lower
  // bound the marker sat at 0% — visibly outside the band it was supposed to be touching.
  it("puts the marker exactly on the band's left edge at the lower bound", () => {
    const m = rangeBar({ ...base, curTick: LOWER });
    expect(m.curPct).toBe(m.lowerPct);
    expect(m.inRange).toBe(true);
    expect(m.curClamped).toBe(false);
  });

  it("puts the marker on the band's right edge at the upper bound, and calls it out of range", () => {
    const m = rangeBar({ ...base, curTick: UPPER });
    expect(m.curPct).toBe(m.upperPct);
    expect(m.inRange).toBe(false); // half-open [lower, upper) — at tickUpper the position is single-sided
    expect(m.outside).toBe("above");
  });

  it("puts a centred price at the midpoint of the band", () => {
    const m = rangeBar({ ...base, curTick: 0 });
    expect(m.curPct).toBeCloseTo((m.lowerPct + m.upperPct) / 2, 10);
  });
});

describe("rangeBar — the band's width is a real dimension", () => {
  it("does not change with the range's absolute width when the pad fraction is the same", () => {
    // This is the property the hardcoded 84% accidentally had and the marker did not: geometry that
    // is a function of the data. Both ranges should read identically because both are "the range,
    // plus 18% of itself on each side".
    const narrow = rangeBar({ tickLower: -50, tickUpper: 50 });
    const wide = rangeBar({ tickLower: -50_000, tickUpper: 50_000 });
    expect(narrow.widthPct).toBeCloseTo(wide.widthPct, 6);
  });

  it("places the band per the pad fraction", () => {
    const m = rangeBar(base); // span 2000, pad 360, domain 2720 wide
    expect(m.lowerPct).toBeCloseTo((360 / 2720) * 100, 6);
    expect(m.widthPct).toBeCloseTo((2000 / 2720) * 100, 6);
  });

  it("narrows the band when the domain stretches to reach an out-of-range price", () => {
    const inside = rangeBar({ ...base, curTick: 0 });
    const outside = rangeBar({ ...base, curTick: LOWER - 1500 });
    expect(outside.widthPct).toBeLessThan(inside.widthPct);
    expect(outside.widthPct).toBeGreaterThan(0);
  });
});

describe("rangeBar — out of range is visible", () => {
  it("places a price below the range outside the band but inside the bar", () => {
    const m = rangeBar({ ...base, curTick: LOWER - 200 });
    expect(m.outside).toBe("below");
    expect(m.inRange).toBe(false);
    expect(m.curClamped).toBe(false);
    expect(m.curPct!).toBeGreaterThan(0);
    expect(m.curPct!).toBeLessThan(m.lowerPct);
  });

  it("places a price above the range outside the band but inside the bar", () => {
    const m = rangeBar({ ...base, curTick: UPPER + 200 });
    expect(m.outside).toBe("above");
    expect(m.curPct!).toBeGreaterThan(m.upperPct);
    expect(m.curPct!).toBeLessThan(100);
  });

  it("pins a runaway price to the edge and reports it, keeping the band drawable", () => {
    const m = rangeBar({ ...base, curTick: LOWER - 2000 * 10 });
    expect(m.curClamped).toBe(true);
    expect(m.curPct).toBe(0);
    expect(m.widthPct).toBeGreaterThan(0);
    expect(m.outside).toBe("below");
  });

  it("pins a runaway price above the range to the far edge", () => {
    const m = rangeBar({ ...base, curTick: UPPER + 2000 * 10 });
    expect(m.curClamped).toBe(true);
    expect(m.curPct).toBe(100);
  });
});

describe("rangeBar — unknown live price", () => {
  it("draws no marker when the tick is unknown, but still draws the band", () => {
    const m = rangeBar({ ...base, curTick: undefined });
    expect(m.ok).toBe(true);
    expect(m.curPct).toBeUndefined();
    expect(m.curClamped).toBe(false);
    expect(m.inRange).toBe(false);
    expect(m.outside).toBeUndefined();
    expect(m.widthPct).toBeGreaterThan(0);
  });
});

describe("rangeBar — degenerate input refuses rather than inventing a band", () => {
  it.each([
    ["zero-width range", { tickLower: 500, tickUpper: 500 }],
    ["inverted range", { tickLower: 500, tickUpper: -500 }],
    ["unset 0/0 range", { tickLower: 0, tickUpper: 0 }],
    ["NaN bound", { tickLower: NaN, tickUpper: 1000 }],
    ["fractional tick", { tickLower: -10.5, tickUpper: 1000 }],
    ["infinite bound", { tickLower: -1000, tickUpper: Infinity }],
  ])("%s", (_label, ticks) => {
    const m = rangeBar({ ...ticks, curTick: 0 });
    expect(m.ok).toBe(false);
    expect(m.widthPct).toBe(0);
  });

  it("never emits NaN into a field a style attribute will read", () => {
    // A NaN percentage does not throw — it silently collapses the element, which is why this is
    // asserted structurally rather than field by field.
    const m = rangeBar({ tickLower: NaN, tickUpper: NaN, curTick: NaN });
    expect(JSON.stringify(m)).not.toContain("null");
    expect(Object.values(m).every((v) => typeof v !== "number" || Number.isFinite(v))).toBe(true);
  });
});

describe("rangeBar — extremes stay finite", () => {
  it("handles a full-range position", () => {
    const m = rangeBar({ tickLower: -887272, tickUpper: 887272, curTick: 0 });
    expect(m.ok).toBe(true);
    for (const pct of [m.lowerPct, m.upperPct, m.curPct!]) {
      expect(Number.isFinite(pct)).toBe(true);
      expect(pct).toBeGreaterThanOrEqual(0);
      expect(pct).toBeLessThanOrEqual(100);
    }
  });

  it("keeps a one-tick range drawable", () => {
    const m = rangeBar({ tickLower: 0, tickUpper: 1, curTick: 0 });
    expect(m.ok).toBe(true);
    expect(m.widthPct).toBeGreaterThan(0);
    expect(m.inRange).toBe(true);
  });
});
