import { describe, expect, it } from "vitest";
import { formatUnits, parseUnits } from "viem";
import { feeEventsUsd } from "@/lib/charts/feeEvents";
import type { HistoryEvent } from "@/lib/data/positionHistory";

const fees = (t: number, f0: bigint, f1: bigint): HistoryEvent => ({ kind: "fees", block: 1n, time: t, fees0: f0, fees1: f1 });
const prices = { dec0: 6, dec1: 18, price0: 1, price1: 3000 };

describe("feeEventsUsd", () => {
  it("converts fee events to dated USD amounts", () => {
    const r = feeEventsUsd([fees(1000, parseUnits("12", 6), parseUnits("0.001", 18))], prices);
    expect(r.points).toEqual([{ t: 1000, usd: 12 + 3 }]);
    expect(r.omitted).toBe(0);
  });

  // The reason this module exists: an 18-decimal amount above 2**53 loses low bits under
  // Number(raw)/1e18, and the drift is invisible in a chart.
  it("uses formatUnits rather than dividing a Number, so large amounts keep their precision", () => {
    // Chosen because the two forms genuinely disagree here: Number(raw)/1e18 gives
    // 12.345678901234617 where the exact decimal is 12.345678901234615. Most values above 2**53 round
    // to the same double, so an arbitrary large amount would make this assertion vacuous.
    const raw = 12_345_678_901_234_615_404n;
    expect(Number(raw) / 1e18).not.toBe(Number(formatUnits(raw, 18)));

    const r = feeEventsUsd([fees(1000, 0n, raw)], { dec0: 6, dec1: 18, price0: 1, price1: 1 });
    expect(r.points[0].usd).toBe(Number(formatUnits(raw, 18)));
    expect(r.points[0].usd).not.toBe(Number(raw) / 1e18);
  });

  it("returns nothing usable when either price is missing, and counts what it dropped", () => {
    const evts = [fees(1000, parseUnits("12", 6), 0n), fees(2000, parseUnits("5", 6), 0n)];
    const r = feeEventsUsd(evts, { ...prices, price1: undefined });
    expect(r.points).toEqual([]);
    expect(r.omitted).toBe(2);
  });

  it("drops events with no resolvable timestamp instead of dating them to the epoch", () => {
    const r = feeEventsUsd(
      [fees(1000, parseUnits("1", 6), 0n), { ...fees(0, parseUnits("9", 6), 0n), time: 0 }, { ...fees(0, parseUnits("9", 6), 0n), time: undefined }],
      prices,
    );
    expect(r.points).toHaveLength(1);
    expect(r.omitted).toBe(2);
  });

  it("collects recenter timestamps separately", () => {
    const r = feeEventsUsd(
      [fees(1000, parseUnits("1", 6), 0n), { kind: "recenter", block: 2n, time: 1500, tickLower: -10, tickUpper: 10 }],
      prices,
    );
    expect(r.recenters).toEqual([1500]);
    expect(r.points).toHaveLength(1);
  });

  it("ignores open and reinvest, which carry no fee amount to step by", () => {
    const r = feeEventsUsd(
      [
        { kind: "open", block: 1n, time: 900 },
        { kind: "reinvest", block: 2n, time: 1200, addedLiquidity: 5n },
        fees(1000, parseUnits("1", 6), 0n),
      ],
      prices,
    );
    expect(r.points).toHaveLength(1);
    expect(r.omitted).toBe(0);
  });

  it("sorts points by time", () => {
    const r = feeEventsUsd([fees(3000, parseUnits("1", 6), 0n), fees(1000, parseUnits("2", 6), 0n)], prices);
    expect(r.points.map((p) => p.t)).toEqual([1000, 3000]);
  });

  it("handles an empty or absent event list", () => {
    expect(feeEventsUsd([], prices)).toEqual({ points: [], recenters: [], omitted: 0 });
    expect(feeEventsUsd(undefined, prices)).toEqual({ points: [], recenters: [], omitted: 0 });
  });
});
