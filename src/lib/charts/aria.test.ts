import { describe, expect, it } from "vitest";
import { rangeBarLabel, splitLabel } from "@/lib/charts/aria";
import { rangeBar } from "@/lib/charts/rangeBar";
import { valueSplit } from "@/lib/charts/split";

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

describe("splitLabel", () => {
  it("states both shares", () => {
    expect(splitLabel(valueSplit(7700, 4731, "USDC", "USDT"), "USDC", "USDT")).toBe("Position value is 62% USDC and 38% USDT.");
  });

  it("adds the finding when the position has gone fully one-sided", () => {
    expect(splitLabel(valueSplit(996, 0.4, "ETH", "USDC"), "ETH", "USDC")).toBe(
      "Position value is 100% ETH and 0% USDC — entirely ETH, so the price has left the range and the position has stopped earning.",
    );
  });

  it("names the other token when the split collapses the other way", () => {
    expect(splitLabel(valueSplit(0, 500, "ETH", "USDC"), "ETH", "USDC")).toBe(
      "Position value is 0% ETH and 100% USDC — entirely USDC, so the price has left the range and the position has stopped earning.",
    );
  });

  it("reports an absent split as unavailable", () => {
    expect(splitLabel(null, "ETH", "USDC")).toBe("Value split between ETH and USDC: not available.");
  });
});
