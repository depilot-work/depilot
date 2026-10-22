import { describe, expect, it } from "vitest";
import { feesPanelEmptyCopy, feesPanelState, poolFeeColumns } from "@/lib/charts/poolFees";
import type { PoolDay } from "@/lib/data/pools";

const DAY = 86_400;
const T0 = 1_700_000_000;

/** Newest-first, as the subgraph actually returns it (`orderDirection: desc`). */
const desc = (fees: number[]): PoolDay[] =>
  fees.map((feesUsd, i) => ({ date: T0 + (fees.length - 1 - i) * DAY, feesUsd, volumeUsd: feesUsd * 300, tvlUsd: 10_000 }));

describe("poolFeeColumns — order", () => {
  // The most dangerous line in the module: a time-mirrored chart is wrong and looks entirely plausible.
  it("returns columns oldest-first from a newest-first source", () => {
    const s = poolFeeColumns(desc([50, 40, 30, 20, 10]))!;
    expect(s.columns.map((c) => c.value)).toEqual([10, 20, 30, 40, 50]);
    expect(s.columns[0].date).toBeLessThan(s.columns[4].date);
  });

  it("marks the newest column as last and reports its value", () => {
    const s = poolFeeColumns(desc([50, 40, 30, 20, 10]))!;
    expect(s.columns[4].isLast).toBe(true);
    expect(s.last).toBe(50); // 50 was the newest in the desc input
    expect(s.lastDate).toBe(s.columns[4].date);
  });

  it("sorts correctly even from an already-ascending source", () => {
    const asc = desc([50, 40, 30, 20, 10]).slice().reverse();
    expect(poolFeeColumns(asc)!.columns.map((c) => c.value)).toEqual([10, 20, 30, 40, 50]);
  });
});

describe("poolFeeColumns — scale", () => {
  it("takes pct against the maximum from a zero baseline", () => {
    const s = poolFeeColumns(desc([100, 50, 25]))!;
    expect(s.max).toBe(100);
    expect(s.columns.map((c) => c.pct)).toEqual([25, 50, 100]);
  });

  // A truncated baseline would make the smallest day render as no bar at all, which reads as "zero".
  it("keeps the smallest non-zero day visible", () => {
    const s = poolFeeColumns(desc([100, 1]))!;
    expect(s.columns.find((c) => c.value === 1)!.pct).toBeGreaterThan(0);
  });

  it("labels exactly one column as the extreme, even on a tie", () => {
    const s = poolFeeColumns(desc([70, 70, 10]))!;
    expect(s.columns.filter((c) => c.isMax)).toHaveLength(1);
  });

  it("reports the max's own date", () => {
    const s = poolFeeColumns(desc([10, 90, 10]))!;
    expect(s.maxDate).toBe(s.columns.find((c) => c.isMax)!.date);
  });

  it("averages and totals over the window", () => {
    const s = poolFeeColumns(desc([10, 20, 30]))!;
    expect(s.total).toBe(60);
    expect(s.avg).toBe(20);
    expect(s.days).toBe(3);
  });
});

describe("poolFeeColumns — bad and empty data", () => {
  it("treats a non-finite or negative fee as a day with no fees", () => {
    const s = poolFeeColumns(desc([NaN, 10, -5]))!;
    expect(s.columns.map((c) => c.value)).toEqual([0, 10, 0]);
    expect(s.zeroDays).toBe(2);
    expect(JSON.stringify(s)).not.toContain("null"); // no NaN anywhere
  });

  it("reports an all-zero fortnight rather than dividing by zero", () => {
    const s = poolFeeColumns(desc([0, 0, 0]))!;
    expect(s.allZero).toBe(true);
    expect(s.max).toBe(0);
    expect(s.columns.every((c) => c.pct === 0)).toBe(true);
  });

  it("refuses an absent or empty series", () => {
    expect(poolFeeColumns(undefined)).toBeNull();
    expect(poolFeeColumns([])).toBeNull();
  });

  it("does not invent days for a young pool", () => {
    const s = poolFeeColumns(desc([10, 20, 30]))!;
    expect(s.days).toBe(3);
    expect(s.columns).toHaveLength(3);
  });

  it("trims from the newest end", () => {
    const s = poolFeeColumns(desc([50, 40, 30, 20, 10]), 2)!;
    // Oldest-first order, keeping the two most recent: 40 then 50.
    expect(s.columns.map((c) => c.value)).toEqual([40, 50]);
  });
});

describe("feesPanelState — the six things the panel can say", () => {
  const base = { hasSource: true, isPending: false, isError: false, days: desc([1, 2]), poolResolved: true };

  it("reports no source before anything else, including pending", () => {
    // With no source the query is never enabled, so it sits at pending forever; a naive
    // pending-first check would show a spinner that never resolves.
    expect(feesPanelState({ ...base, hasSource: false, isPending: true }).kind).toBe("no-source");
  });

  it("reports loading while the query is in flight", () => {
    expect(feesPanelState({ ...base, isPending: true, days: undefined, poolResolved: false }).kind).toBe("loading");
  });

  // Observed live: a 502 from the subgraph gateway ("bad indexers: … indexing_error") is the source
  // being broken, not the pool being unknown to it.
  it("distinguishes a failed query from an unindexed pool", () => {
    expect(feesPanelState({ ...base, isError: true, days: undefined }).kind).toBe("source-error");
  });

  it("reports not-indexed when the pool resolved to nothing", () => {
    expect(feesPanelState({ ...base, days: undefined }).kind).toBe("not-indexed");
  });

  it("distinguishes a found pool with no day rows", () => {
    expect(feesPanelState({ ...base, days: [] }).kind).toBe("no-days");
  });

  it("is ready with a series when there are rows", () => {
    const s = feesPanelState(base);
    expect(s.kind).toBe("ready");
    if (s.kind === "ready") expect(s.series.days).toBe(2);
  });
});

// task_189: the gateway carries daily volume, so the panel's source is the gateway (any chain it
// serves) with The Graph in reserve — and when neither has the days, the panel says why, naming the
// backup when it is off rather than "temporarily unavailable".
describe("feesPanelState — gateway first, The Graph in reserve (task_189)", () => {
  const base = { hasSource: true, isPending: false, isError: false, days: undefined, poolResolved: true };

  it("tells a gateway that did not answer from one that does not list the pool", () => {
    expect(feesPanelState({ ...base, gatewayFailed: true })).toEqual({ kind: "source-error" });
    expect(feesPanelState({ ...base })).toEqual({ kind: "not-indexed" });
  });

  it("carries what the backup did", () => {
    expect(feesPanelState({ ...base, reserve: "off" })).toEqual({ kind: "not-indexed", reserve: "off" });
    expect(feesPanelState({ ...base, gatewayFailed: true, reserve: "failed" })).toEqual({ kind: "source-error", reserve: "failed" });
  });

  it("says the backup is off, never 'temporarily'", () => {
    const off = feesPanelEmptyCopy({ kind: "not-indexed", reserve: "off" });
    expect(off).toBe(
      "Uniswap's pool analytics does not list this pool, and the backup index (The Graph) is off, so there is no daily fee history for it here.",
    );
    expect(feesPanelEmptyCopy({ kind: "source-error", reserve: "failed" })).toMatch(/did not answer, and the backup index \(The Graph\) is not answering\.$/);
    for (const kind of ["no-source", "loading", "source-error", "not-indexed", "no-days"] as const) {
      expect(feesPanelEmptyCopy({ kind })).not.toMatch(/temporarily|try again/i);
    }
  });
});
