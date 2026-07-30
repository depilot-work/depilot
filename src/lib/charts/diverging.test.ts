import { describe, expect, it } from "vitest";
import { feesVsIl } from "@/lib/charts/diverging";

describe("feesVsIl", () => {
  it("puts fees ahead when they more than cover the divergence", () => {
    const m = feesVsIl({ feesUsd: 42, ilUsd: -18 })!;
    expect(m.verdict).toBe("fees-ahead");
    expect(m.net).toBeCloseTo(24, 10);
    expect(m.maxAbs).toBe(42);
    expect(m.up.pct).toBe(100); // fees are the larger magnitude, so they set the scale
    expect(m.down.pct).toBeCloseTo((18 / 42) * 100, 10);
  });

  it("puts IL ahead when the divergence outweighs the fees", () => {
    const m = feesVsIl({ feesUsd: 12, ilUsd: -55 })!;
    expect(m.verdict).toBe("il-ahead");
    expect(m.net).toBeCloseTo(-43, 10);
    expect(m.down.pct).toBe(100);
    expect(m.up.pct).toBeCloseTo((12 / 55) * 100, 10);
  });

  // The property that makes this one chart rather than two: both bars are measured against the same
  // maxAbs, so their lengths are in the same ratio as their dollar values.
  it("measures both bars on one scale", () => {
    for (const [fees, il] of [
      [42, -18],
      [12, -55],
      [1, -1],
      [1000, -0.5],
    ]) {
      const m = feesVsIl({ feesUsd: fees, ilUsd: il })!;
      expect(m.up.pct / m.down.pct).toBeCloseTo(Math.abs(fees) / Math.abs(il), 8);
      expect(Math.max(m.up.pct, m.down.pct)).toBeCloseTo(100, 10);
    }
  });

  it("keeps the sign when divergence helped, rather than calling it a loss", () => {
    const m = feesVsIl({ feesUsd: 10, ilUsd: 4 })!;
    expect(m.down.usd).toBe(4); // signed — the component draws it upward
    expect(m.net).toBeCloseTo(14, 10);
    expect(m.verdict).toBe("fees-ahead");
  });

  it("calls a wash even instead of printing a signed zero", () => {
    const m = feesVsIl({ feesUsd: 20, ilUsd: -20 })!;
    expect(m.verdict).toBe("even");
    const nearly = feesVsIl({ feesUsd: 20, ilUsd: -20.004 })!;
    expect(nearly.verdict).toBe("even");
  });

  // The live regression: fees 0.0351 and IL -0.1149 printed as "$0.04", "$0.11", "behind by $0.08" —
  // three numbers on screen that do not add up.
  it("makes the printed numbers add up", () => {
    for (const [fees, il] of [
      [0.0351, -0.1149],
      [1.005, -2.004],
      [42.4949, -18.5051],
      [0.126, -0.124],
    ]) {
      const m = feesVsIl({ feesUsd: fees, ilUsd: il })!;
      const shown = (n: number) => Number(n.toFixed(2));
      expect(shown(m.up.usd) + shown(m.down.usd)).toBeCloseTo(shown(m.net), 10);
    }
  });

  it("keeps the bar geometry consistent with the rounded values it prints", () => {
    const m = feesVsIl({ feesUsd: 0.0351, ilUsd: -0.1149 })!;
    expect(m.up.usd).toBe(0.04);
    expect(m.down.usd).toBe(-0.11);
    expect(m.net).toBeCloseTo(-0.07, 10);
    expect(m.up.pct / m.down.pct).toBeCloseTo(0.04 / 0.11, 8);
  });

  it("refuses when there is nothing to compare", () => {
    expect(feesVsIl({ feesUsd: 0, ilUsd: 0 })).toBeNull();
    expect(feesVsIl({ feesUsd: 0.001, ilUsd: -0.001 })).toBeNull(); // both below half a cent
  });

  it("refuses non-finite input, and negative fees, rather than drawing nonsense", () => {
    expect(feesVsIl({ feesUsd: NaN, ilUsd: -1 })).toBeNull();
    expect(feesVsIl({ feesUsd: 1, ilUsd: Infinity })).toBeNull();
    expect(feesVsIl({ feesUsd: -5, ilUsd: -1 })).toBeNull();
  });

  it("draws a one-sided comparison when the other side is zero", () => {
    const noIl = feesVsIl({ feesUsd: 30, ilUsd: 0 })!;
    expect(noIl.up.pct).toBe(100);
    expect(noIl.down.pct).toBe(0);
    expect(noIl.verdict).toBe("fees-ahead");

    const noFees = feesVsIl({ feesUsd: 0, ilUsd: -30 })!;
    expect(noFees.up.pct).toBe(0);
    expect(noFees.down.pct).toBe(100);
    expect(noFees.verdict).toBe("il-ahead");
  });
});
