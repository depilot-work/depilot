import { describe, expect, it } from "vitest";
import { rangeBarLabel } from "@/lib/charts/aria";
import { rangeBar } from "@/lib/charts/rangeBar";

const prices = { min: "0.9985", cur: "1.0002", max: "1.0015", pair: "USDC/USDT" };

describe("rangeBarLabel", () => {
  it("states the bounds and that the position is earning when in range", () => {
    const m = rangeBar({ tickLower: -1000, tickUpper: 1000, curTick: 0 });
    expect(rangeBarLabel(m, prices)).toBe(
      "Price range for USDC/USDT: 0.9985 to 1.0015. Live price 1.0002 is inside the range, so the position is earning fees.",
    );
  });

  it("names the side the price left on", () => {
    const m = rangeBar({ tickLower: -1000, tickUpper: 1000, curTick: -1200 });
    expect(rangeBarLabel(m, prices)).toBe(
      "Price range for USDC/USDT: 0.9985 to 1.0015. Live price 1.0002 is below the lower bound, so the position is out of range and earning no fees.",
    );
  });

  it("says when the price is further out than the bar can show", () => {
    const m = rangeBar({ tickLower: -1000, tickUpper: 1000, curTick: 30_000 });
    expect(rangeBarLabel(m, prices)).toBe(
      "Price range for USDC/USDT: 0.9985 to 1.0015. Live price 1.0002 is above the upper bound, further out than the bar can show, so the position is out of range and earning no fees.",
    );
  });

  it("says the live price is unknown rather than implying a position", () => {
    const m = rangeBar({ tickLower: -1000, tickUpper: 1000, curTick: undefined });
    expect(rangeBarLabel(m, { ...prices, cur: undefined })).toBe("Price range for USDC/USDT: 0.9985 to 1.0015. Live price unknown.");
  });

  it("reports a degenerate range as unavailable", () => {
    const m = rangeBar({ tickLower: 0, tickUpper: 0 });
    expect(rangeBarLabel(m, prices)).toBe("Price range for USDC/USDT: not available.");
  });
});
