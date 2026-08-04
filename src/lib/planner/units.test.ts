import { describe, expect, it } from "vitest";
import { usdToUnits } from "@/lib/planner/units";

describe("usdToUnits", () => {
  it("sizes an amount whose ratio falls into exponential notation", () => {
    // The shipped bug: 0.025/63461.38 = 3.939403555219842e-7, and a decimal-string trimmer splitting
    // on "." read that as "3.939403" — 393940300 base units instead of 39, a factor of ~10^7.
    expect(usdToUnits(0.025, 63461.38355608214, 8)).toBe(39n);
  });

  it("keeps sub-1e-6 amounts of an 8-decimal token instead of flooring them to zero", () => {
    // The other half of the same bug: a 6-fractional-digit cap is coarser than WBTC's 8 decimals.
    expect(usdToUnits(0.02, 63461.38355608214, 8)).toBe(31n); // 3.15e-7 WBTC — used to trim to zero
    expect(usdToUnits(0.001, 63461.38355608214, 8)).toBe(1n); // down to the last satoshi
    expect(usdToUnits(0.0001, 63461.38355608214, 8)).toBe(0n); // genuinely below one base unit
  });

  it("keeps more precision than the 6-digit string route it replaced", () => {
    // ratio 4.3041015…e-5: the old path truncated at "0.000043" and lost the tail.
    expect(usdToUnits(0.08, 1858.6922079550557, 18)).toBe(43041015000000n);
  });

  it("treats a $1-par token as identity", () => {
    expect(usdToUnits(12.34, 1, 6)).toBe(12340000n);
  });

  it("always rounds down — these figures are compared against a balance", () => {
    // 1/3 of a 6-decimal token is 0.333333…; rounding up would put the leg past idle.
    expect(usdToUnits(1 / 3, 1, 6)).toBe(333333n);
  });

  it("returns 0n rather than throwing on a missing or nonsense price", () => {
    expect(usdToUnits(10, 0, 18)).toBe(0n);
    expect(usdToUnits(10, NaN, 18)).toBe(0n);
    expect(usdToUnits(0, 1800, 18)).toBe(0n);
    expect(usdToUnits(-5, 1800, 18)).toBe(0n);
  });
});
