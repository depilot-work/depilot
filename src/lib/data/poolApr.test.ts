import { describe, expect, it, vi } from "vitest";
import { resolvePoolApr } from "./poolApr";

// 42161 (Arbitrum) is gateway-served; 1301 (Unichain Sepolia) is served by neither source and must
// stay honest about it rather than inventing a number.
const ARBITRUM = 42161;
const UNSERVED = 1301;
const POOL_ID = "0x864ABCA0A6202DBA775B9D60AC017C5B1B6B8B0B8B0B8B0B8B0B8B0B8B0B8B0B";

const days = (n: number, feesUsd = 100) => Array.from({ length: n }, () => ({ feesUsd }));
const gateway = (pct?: number) => async () => ({ [POOL_ID.toLowerCase()]: { aprPct: pct } });
const none = async () => ({});

describe("resolvePoolApr — gateway first, subgraph in reserve (task_189)", () => {
  it("takes the gateway's figure even when a subgraph record is at hand", async () => {
    const apr = await resolvePoolApr(ARBITRUM, POOL_ID, { tvlUsd: 365_000, days: days(14) }, gateway(4.11));
    expect(apr).toEqual({ pct: 4.11, windowDays: 1, source: "gateway" });
  });

  it("never carries a 14-day average", async () => {
    const apr = await resolvePoolApr(ARBITRUM, POOL_ID, { tvlUsd: 365_000, days: days(14) }, none);
    expect(apr).toEqual({ pct: 10, windowDays: 1, source: "subgraph" });
    expect(apr).not.toHaveProperty("avgPct");
  });

  it("uses the per-pool gateway figure for a pool the ExploreStats map does not list", async () => {
    const apr = await resolvePoolApr(ARBITRUM, POOL_ID, { tvlUsd: 365_000, days: days(14) }, none, { gatewayPct: 2.5 });
    expect(apr).toEqual({ pct: 2.5, windowDays: 1, source: "gateway" });
  });

  it("prefers the map over the per-pool figure, so the shelf and the card agree", async () => {
    const apr = await resolvePoolApr(ARBITRUM, POOL_ID, null, gateway(4.11), { gatewayPct: 2.5 });
    expect(apr?.pct).toBe(4.11);
  });

  it("falls to the subgraph's last COMPLETE day when no gateway source has the pool", async () => {
    // Newest first: days[0] is today and still filling; days[1] is the day that is actually over.
    const series = [{ feesUsd: 10 }, { feesUsd: 100 }, { feesUsd: 100 }];
    const apr = await resolvePoolApr(ARBITRUM, POOL_ID, { tvlUsd: 365_000, days: series }, none);
    expect(apr?.pct).toBeCloseTo(10, 6);
    expect(apr?.source).toBe("subgraph");
  });

  it("matches the poolId case-insensitively — the gateway keys lowercase, callers do not", async () => {
    const apr = await resolvePoolApr(ARBITRUM, POOL_ID.toUpperCase().replace("0X", "0x"), null, gateway(4.11));
    expect(apr?.source).toBe("gateway");
  });

  // task_155: a token without a price leaves the pool's TVL unvalued — no base for the subgraph's fees.
  it("has nothing when only the subgraph answered and its TVL could not be valued", async () => {
    expect(await resolvePoolApr(ARBITRUM, POOL_ID, { tvlUsd: undefined, days: days(14) }, none)).toBeUndefined();
  });

  // task_156: a quiet pool's 14 rows are a year old; the subgraph answers, and its answer is zero.
  it("answers 0 for a reserve record whose rows are a year old", async () => {
    const NOW = 1_790_812_683;
    const old = Array.from({ length: 14 }, (_, i) => ({ date: NOW - (415 + i) * 86_400, feesUsd: 2 }));
    const apr = await resolvePoolApr(ARBITRUM, POOL_ID, { tvlUsd: 1_042, days: old, indexedAt: NOW }, none);
    expect(apr).toEqual({ pct: 0, windowDays: 1, source: "subgraph" });
  });

  it("stays undefined when no source has the pool", async () => {
    expect(await resolvePoolApr(ARBITRUM, POOL_ID, null, none)).toBeUndefined();
  });

  it("does not call the gateway at all for a chain it does not serve", async () => {
    const load = vi.fn(gateway(4.11));
    expect(await resolvePoolApr(UNSERVED, POOL_ID, null, load)).toBeUndefined();
    expect(load).not.toHaveBeenCalled();
  });

  it("swallows a gateway failure and moves on to the next source", async () => {
    const load = async () => {
      throw new Error("explore gateway 503");
    };
    await expect(resolvePoolApr(ARBITRUM, POOL_ID, null, load)).resolves.toBeUndefined();
    expect(await resolvePoolApr(ARBITRUM, POOL_ID, { tvlUsd: 365_000, days: days(2) }, load)).toEqual({
      pct: 10,
      windowDays: 1,
      source: "subgraph",
    });
  });
});
