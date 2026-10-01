import { describe, expect, it, vi } from "vitest";
import { resolvePoolApr } from "./poolApr";

// 42161 (Arbitrum) and 1 (Ethereum) are gateway-served with no V4 analytics subgraph — the exact
// combination that made every position card there read "APR —". 1301 (Unichain Sepolia) is served by
// neither, and must stay honest about it rather than inventing a number.
const ARBITRUM = 42161;
const UNSERVED = 1301;
const POOL_ID = "0x864ABCA0A6202DBA775B9D60AC017C5B1B6B8B0B8B0B8B0B8B0B8B0B8B0B8B0B";

const days = (n: number, feesUsd = 100) => Array.from({ length: n }, () => ({ feesUsd }));
const gateway = (pct?: number) => async () => ({ [POOL_ID.toLowerCase()]: { aprPct: pct } });

describe("resolvePoolApr", () => {
  it("prefers the subgraph, headlines one day and carries the fortnight beside it", async () => {
    const apr = await resolvePoolApr(ARBITRUM, POOL_ID, { tvlUsd: 365_000, days: days(14) }, gateway(99));
    expect(apr).toEqual({ pct: 10, windowDays: 1, source: "subgraph", avgPct: 10, avgWindowDays: 14 });
  });

  it("headlines the last COMPLETE day, not today's partial one", async () => {
    // Newest first: days[0] is today and still filling, so a headline built on it would ramp through
    // the day and reset at midnight. days[1] is the day that is actually over.
    const series = [{ feesUsd: 10 }, { feesUsd: 100 }, { feesUsd: 100 }];
    const apr = await resolvePoolApr(ARBITRUM, POOL_ID, { tvlUsd: 365_000, days: series }, gateway(99));
    expect(apr?.pct).toBeCloseTo(10, 6); // 100/365k * 365 * 100 — the complete day
    expect(apr?.avgPct).toBeCloseTo(7, 6); // (10+100+100)/3 averaged, which today's day does drag down
  });

  it("uses today when it is the only day there is", async () => {
    const apr = await resolvePoolApr(ARBITRUM, POOL_ID, { tvlUsd: 365_000, days: days(1) }, gateway(99));
    expect(apr?.pct).toBeCloseTo(10, 6);
    expect(apr?.avgWindowDays).toBe(1);
  });

  it("reports the real day count of the smoothed figure for a young pool", async () => {
    const apr = await resolvePoolApr(ARBITRUM, POOL_ID, { tvlUsd: 365_000, days: days(3) }, gateway(99));
    expect(apr?.windowDays).toBe(1);
    expect(apr?.avgWindowDays).toBe(3);
  });

  it("has no smoothed figure on the gateway, which has no per-day history at all", async () => {
    const apr = await resolvePoolApr(ARBITRUM, POOL_ID, null, gateway(4.11));
    expect(apr?.avgPct).toBeUndefined();
    expect(apr?.avgWindowDays).toBeUndefined();
  });

  it("falls back to the gateway with a 24h window when there is no subgraph record", async () => {
    const apr = await resolvePoolApr(ARBITRUM, POOL_ID, null, gateway(4.11));
    expect(apr).toEqual({ pct: 4.11, windowDays: 1, source: "gateway" });
  });

  it("matches the poolId case-insensitively — the gateway keys lowercase, callers do not", async () => {
    const apr = await resolvePoolApr(ARBITRUM, POOL_ID.toUpperCase().replace("0X", "0x"), null, gateway(4.11));
    expect(apr?.source).toBe("gateway");
  });

  it("falls back when the subgraph answered but its TVL is zero", async () => {
    const apr = await resolvePoolApr(ARBITRUM, POOL_ID, { tvlUsd: 0, days: days(14) }, gateway(4.11));
    expect(apr).toEqual({ pct: 4.11, windowDays: 1, source: "gateway" });
  });

  // task_155: a token without a price leaves the pool's TVL unvalued — no base for the subgraph's fees.
  it("falls back when the subgraph answered but its TVL could not be valued", async () => {
    const apr = await resolvePoolApr(ARBITRUM, POOL_ID, { tvlUsd: undefined, days: days(14) }, gateway(4.11));
    expect(apr).toEqual({ pct: 4.11, windowDays: 1, source: "gateway" });
  });

  // task_156: a quiet pool's 14 rows are a year old; the subgraph answers, and its answer is zero.
  it("answers 0 / 0 over 14 calendar days for a pool whose rows are a year old", async () => {
    const NOW = 1_790_812_683;
    const old = Array.from({ length: 14 }, (_, i) => ({ date: NOW - (415 + i) * 86_400, feesUsd: 2 }));
    const apr = await resolvePoolApr(ARBITRUM, POOL_ID, { tvlUsd: 1_042, days: old, indexedAt: NOW }, gateway(99));
    expect(apr).toEqual({ pct: 0, windowDays: 1, source: "subgraph", avgPct: 0, avgWindowDays: 14 });
  });

  it("stays undefined when the gateway has no row for this pool", async () => {
    expect(await resolvePoolApr(ARBITRUM, POOL_ID, null, async () => ({}))).toBeUndefined();
  });

  it("does not call the gateway at all for a chain it does not serve", async () => {
    const load = vi.fn(gateway(4.11));
    expect(await resolvePoolApr(UNSERVED, POOL_ID, null, load)).toBeUndefined();
    expect(load).not.toHaveBeenCalled();
  });

  it("swallows a gateway failure — no APR is a dash, not a broken pool request", async () => {
    const load = async () => {
      throw new Error("explore gateway 503");
    };
    await expect(resolvePoolApr(ARBITRUM, POOL_ID, null, load)).resolves.toBeUndefined();
  });
});
