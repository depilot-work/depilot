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
  it("prefers the subgraph and reports how many days it actually averaged", async () => {
    const apr = await resolvePoolApr(ARBITRUM, POOL_ID, { tvlUsd: 365_000, days: days(14) }, gateway(99));
    expect(apr).toEqual({ pct: 10, windowDays: 14, source: "subgraph" });
  });

  it("reports the real day count for a pool younger than the requested window", async () => {
    const apr = await resolvePoolApr(ARBITRUM, POOL_ID, { tvlUsd: 365_000, days: days(3) }, gateway(99));
    expect(apr?.windowDays).toBe(3);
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
