import { describe, expect, it } from "vitest";
import { columnsLabel, divergingLabel, rangeBarLabel, splitLabel, stepsLabel } from "@/lib/charts/aria";
import { rangeBar } from "@/lib/charts/rangeBar";
import { feesVsIl } from "@/lib/charts/diverging";
import { valueSplit } from "@/lib/charts/split";
import { cumulativeFeeSteps } from "@/lib/charts/steps";
import { poolFeeColumns } from "@/lib/charts/poolFees";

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

describe("divergingLabel", () => {
  it("leads with the net, because the net is the finding", () => {
    expect(divergingLabel(feesVsIl({ feesUsd: 42, ilUsd: -18 })!)).toBe(
      "Ahead by $24.00: $42.00 of fees earned against $18.00 lost to divergence. Excludes gas.",
    );
  });

  it("says behind when divergence outweighs the fees", () => {
    expect(divergingLabel(feesVsIl({ feesUsd: 12, ilUsd: -55 })!)).toBe(
      "Behind by $43.00: $12.00 of fees earned against $55.00 lost to divergence. Excludes gas.",
    );
  });

  it("calls divergence a gain when it helped, not a loss", () => {
    expect(divergingLabel(feesVsIl({ feesUsd: 10, ilUsd: 4 })!)).toBe(
      "Ahead by $14.00: $10.00 of fees earned against $4.00 gained from divergence. Excludes gas.",
    );
  });

  it("says the two cancel out rather than printing a signed zero", () => {
    expect(divergingLabel(feesVsIl({ feesUsd: 20, ilUsd: -20 })!)).toBe(
      "$20.00 of fees earned against $20.00 lost to divergence — the two cancel out.",
    );
  });
});

describe("stepsLabel", () => {
  const pts = [
    { t: 1_700_000_000, usd: 10 },
    { t: 1_700_100_000, usd: 20 },
  ];

  it("says the total was recorded at N collects, not measured over N days", () => {
    const m = cumulativeFeeSteps(pts, { now: 1_700_200_000 })!;
    expect(stepsLabel(m, { from: "2023-11-14", to: "2023-11-15" })).toBe(
      "Cumulative fees reached $30.00, recorded at 2 collects between 2023-11-14 and 2023-11-15.",
    );
  });

  it("mentions recenters when there are any", () => {
    const m = cumulativeFeeSteps(pts, { now: 1_700_200_000, recenters: [1_700_050_000] })!;
    expect(stepsLabel(m, { from: "a", to: "b" })).toContain("1 recenter in that window.");
  });

  it("pluralises recenters", () => {
    const m = cumulativeFeeSteps(pts, { now: 1_700_200_000, recenters: [1_700_020_000, 1_700_080_000] })!;
    expect(stepsLabel(m, { from: "a", to: "b" })).toContain("2 recenters in that window.");
  });

  it("says there is not enough to chart rather than describing an absent chart", () => {
    expect(stepsLabel(null, { from: "a", to: "b" })).toBe("Cumulative fees: not enough recorded events to chart.");
  });
});

describe("columnsLabel", () => {
  const DAY = 86_400;
  const T0 = 1_700_000_000;
  const days = (fees: number[]) => fees.map((feesUsd, i) => ({ date: T0 + i * DAY, feesUsd, volumeUsd: 0, tvlUsd: 0 }));

  it("names whose fees these are, and states max, latest and average", () => {
    const s = poolFeeColumns(days([10, 90, 20]))!;
    expect(columnsLabel({ title: "Pool swap fees per day", series: s })).toBe(
      "Pool swap fees per day, last 3 days: highest $90.00 on 2023-11-15, latest $20.00, daily average $40.00.",
    );
  });

  it("calls out quiet days, which render as no bar and are otherwise invisible", () => {
    const s = poolFeeColumns(days([10, 0, 0, 20]))!;
    expect(columnsLabel({ title: "Pool swap fees per day", series: s })).toContain("2 days with no fees.");
  });

  it("uses the singular for one quiet day", () => {
    const s = poolFeeColumns(days([10, 0, 20]))!;
    expect(columnsLabel({ title: "Pool swap fees per day", series: s })).toContain("1 day with no fees.");
  });

  it("says no fees at all rather than reporting a max of $0.00", () => {
    const s = poolFeeColumns(days([0, 0]))!;
    expect(columnsLabel({ title: "Pool swap fees per day", series: s })).toBe(
      "Pool swap fees per day: no fees recorded on any of the last 2 days.",
    );
  });
});
