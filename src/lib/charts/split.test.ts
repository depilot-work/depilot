import { describe, expect, it } from "vitest";
import { valueSplit } from "@/lib/charts/split";

describe("valueSplit", () => {
  it("splits a normal position", () => {
    const m = valueSplit(7700, 4731, "USDC", "USDT")!;
    expect(m.pct0).toBe(62);
    expect(m.pct1).toBe(38);
    expect(m.single).toBe(false);
    expect(m.caption).toBe("62% USDC · 38% USDT");
  });

  // The whole reason this is a function: rounding both sides independently would print 33% / 67%
  // here (33.4 → 33, 66.6 → 67) which is fine, but 62.5/37.5-style inputs print pairs that do not
  // sum to 100. The complement makes that structurally impossible.
  it("always sums to exactly 100", () => {
    for (const [a, b] of [
      [33.4, 66.6],
      [62.5, 37.5],
      [1, 2],
      [0.5, 99.5],
      [1 / 3, 2 / 3],
      [99.9, 0.1],
    ]) {
      const m = valueSplit(a, b, "A", "B")!;
      expect(m.pct0 + m.pct1).toBe(100);
    }
  });

  it("collapses to a single segment when one side rounds away", () => {
    const m = valueSplit(996, 0.4, "ETH", "USDC")!;
    expect(m.pct0).toBe(100);
    expect(m.pct1).toBe(0);
    expect(m.single).toBe(true);
    expect(m.caption).toBe("100% ETH · 0% USDC");
  });

  it("collapses the other way too", () => {
    const m = valueSplit(0, 500, "ETH", "USDC")!;
    expect(m.pct0).toBe(0);
    expect(m.pct1).toBe(100);
    expect(m.single).toBe(true);
  });

  it("refuses when there is no value to split", () => {
    expect(valueSplit(0, 0, "A", "B")).toBeNull();
  });

  it("refuses negative or non-finite input rather than drawing a broken bar", () => {
    expect(valueSplit(-5, 10, "A", "B")).toBeNull();
    expect(valueSplit(10, -5, "A", "B")).toBeNull();
    expect(valueSplit(NaN, 10, "A", "B")).toBeNull();
    expect(valueSplit(10, Infinity, "A", "B")).toBeNull();
  });

  it("never emits a percentage outside 0..100", () => {
    for (const [a, b] of [
      [1e-9, 1e9],
      [1e9, 1e-9],
      [1, 1],
    ]) {
      const m = valueSplit(a, b, "A", "B")!;
      for (const pct of [m.pct0, m.pct1]) {
        expect(pct).toBeGreaterThanOrEqual(0);
        expect(pct).toBeLessThanOrEqual(100);
      }
    }
  });
});
