import { describe, expect, it } from "vitest";
import { clampPct, isTick, linearPct, niceMax } from "@/lib/charts/scale";

describe("clampPct", () => {
  it("passes values already inside the domain", () => {
    expect(clampPct(0)).toBe(0);
    expect(clampPct(42.5)).toBe(42.5);
    expect(clampPct(100)).toBe(100);
  });

  it("clamps both ends", () => {
    expect(clampPct(-12)).toBe(0);
    expect(clampPct(180)).toBe(100);
  });
});

describe("linearPct", () => {
  it("maps min, midpoint and max", () => {
    expect(linearPct(-100, -100, 100)).toBe(0);
    expect(linearPct(0, -100, 100)).toBe(50);
    expect(linearPct(100, -100, 100)).toBe(100);
  });

  it("returns values outside 0..100 for values outside the domain, rather than clamping", () => {
    // Callers need to tell "off the scale" apart from "at the edge" — clamping here would erase that.
    expect(linearPct(-200, -100, 100)).toBe(-50);
    expect(linearPct(200, -100, 100)).toBe(150);
  });

  it("refuses a span that is not a usable scale", () => {
    expect(linearPct(5, 10, 10)).toBeUndefined(); // zero width
    expect(linearPct(5, 10, 0)).toBeUndefined(); // inverted
  });

  it("refuses non-finite input rather than emitting NaN", () => {
    expect(linearPct(NaN, 0, 10)).toBeUndefined();
    expect(linearPct(5, NaN, 10)).toBeUndefined();
    expect(linearPct(5, 0, Infinity)).toBeUndefined();
  });
});

describe("niceMax", () => {
  it("rounds up to a clean 1/2/5 x 10^k", () => {
    expect(niceMax(412)).toBe(500);
    expect(niceMax(4.2)).toBe(5);
    expect(niceMax(8_500)).toBe(10_000);
    expect(niceMax(1)).toBe(1);
    expect(niceMax(1.4)).toBe(2);
    expect(niceMax(180)).toBe(200);
  });

  it("returns 0 for an empty or invalid series", () => {
    expect(niceMax(0)).toBe(0);
    expect(niceMax(-5)).toBe(0);
    expect(niceMax(NaN)).toBe(0);
  });
});

describe("isTick", () => {
  it("accepts real int24-shaped ticks including zero and negatives", () => {
    expect(isTick(0)).toBe(true);
    expect(isTick(-887272)).toBe(true);
    expect(isTick(202500)).toBe(true);
  });

  it("rejects anything that could reach a style attribute as NaN", () => {
    expect(isTick(1.5)).toBe(false);
    expect(isTick(NaN)).toBe(false);
    expect(isTick(Infinity)).toBe(false);
    expect(isTick("3")).toBe(false);
    expect(isTick(undefined)).toBe(false);
    expect(isTick(null)).toBe(false);
  });
});
