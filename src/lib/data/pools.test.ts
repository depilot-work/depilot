import { describe, it, expect, vi, afterEach } from "vitest";
import { looksStable, defaultTickRange, feeAprPct, fetchHooklessPools, fetchPool } from "./pools";
import { NATIVE_ADDRESS } from "@/lib/types";

const USDC = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
const USDT = "0xdac17f958d2ee523a2206206994597c13d831ec7";

function mockFetch(payload: unknown, ok = true, status = 200) {
  const fn = vi.fn(async () => ({ ok, status, json: async () => payload }) as unknown as Response);
  vi.stubGlobal("fetch", fn);
  return fn;
}
function lastBody(fn: ReturnType<typeof vi.fn>): string {
  return JSON.parse((fn.mock.calls[0][1] as RequestInit).body as string).query;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("looksStable", () => {
  it.each(["USDC", "usdt", "DAI", "USDe", "FRAX", "usdc.e", "PYUSD"])("%s → true", (s) =>
    expect(looksStable(s)).toBe(true),
  );
  it.each(["WETH", "ETH", "WBTC", "PEPE", undefined])("%s → false", (s) =>
    expect(looksStable(s as string | undefined)).toBe(false),
  );
});

describe("feeAprPct — annualized fee APR", () => {
  it("dailyFees/tvl * 365 * 100", () => {
    expect(feeAprPct(100, 365000)).toBe(10); // 100/365000 * 365 * 100
    expect(feeAprPct(0, 1000)).toBe(0);
  });
  it("undefined when TVL is non-positive or missing", () => {
    expect(feeAprPct(50, 0)).toBeUndefined();
    expect(feeAprPct(50, undefined)).toBeUndefined();
    expect(feeAprPct(50, -1)).toBeUndefined();
  });
});

describe("defaultTickRange — symmetric, spacing*100", () => {
  it.each([
    [1, -100, 100],
    [10, -1000, 1000],
    [60, -6000, 6000],
  ])("spacing %d", (sp, lo, hi) => expect(defaultTickRange(sp)).toEqual({ tickLower: lo, tickUpper: hi }));
});

describe("fetchHooklessPools", () => {
  it("returns [] (no fetch) when no subgraph key is configured", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "");
    const fn = mockFetch({});
    expect(await fetchHooklessPools(130, { stableOnly: true })).toEqual([]);
    expect(fn).not.toHaveBeenCalled();
  });

  it("pushes the stable/stable + TVL filter into the GraphQL query and maps the result", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "k");
    const fn = mockFetch({
      data: {
        pools: [
          {
            id: "0xpool",
            feeTier: "100",
            tickSpacing: "1",
            hooks: "0x0000000000000000000000000000000000000000",
            totalValueLockedUSD: "1234567",
            token0: { id: USDC, symbol: "USDC", decimals: "6" },
            token1: { id: USDT, symbol: "USDT", decimals: "6" },
            poolDayData: [{ feesUSD: "1234.567" }], // avg daily fees / tvl * 365 * 100 = 36.5%
          },
        ],
      },
    });
    const out = await fetchHooklessPools(130, { stableOnly: true, minTvlUsd: 1000 });
    const q = lastBody(fn);
    expect(q).toContain("token0_in");
    expect(q).toContain("token1_in");
    expect(q).toContain('totalValueLockedUSD_gte: "1000"');
    expect(q).toContain("poolDayData");
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      currency0: USDC,
      currency1: USDT,
      fee: 100,
      tickSpacing: 1,
      symbol0: "USDC",
      symbol1: "USDT",
      decimals0: 6,
      decimals1: 6,
      tvlUsd: 1234567,
    });
    expect(out[0].aprPct).toBeCloseTo(36.5, 6);
  });

  it("omits the token_in filter on the non-stable path", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "k");
    const fn = mockFetch({ data: { pools: [] } });
    await fetchHooklessPools(130, { stableOnly: false });
    expect(lastBody(fn)).not.toContain("token0_in");
  });

  it("throws a clean error on a non-ok response", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "k");
    mockFetch({}, false, 502);
    await expect(fetchHooklessPools(130, { stableOnly: true })).rejects.toThrow(/502/);
  });
});

describe("fetchPool", () => {
  it("returns null when no subgraph key is configured", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "");
    expect(await fetchPool(130, "0xpool")).toBeNull();
  });

  it("maps a full pool incl. bigint liquidity, tick, and day data; normalizes zero→native", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "k");
    mockFetch({
      data: {
        pool: {
          id: "0xpool",
          feeTier: "100",
          tickSpacing: "1",
          hooks: "0x0000000000000000000000000000000000000000",
          liquidity: "123456789012345",
          tick: "-276324",
          token0Price: "1.0001",
          token1Price: "0.9999",
          volumeUSD: "5000",
          feesUSD: "12",
          txCount: "42",
          totalValueLockedUSD: "999",
          totalValueLockedToken0: "500",
          totalValueLockedToken1: "499",
          createdAtTimestamp: "1700000000",
          token0: { id: "0x0000000000000000000000000000000000000000", symbol: "ETH", decimals: "18" },
          token1: { id: USDC, symbol: "USDC", decimals: "6" },
          poolDayData: [{ date: 1700000000, volumeUSD: "100", feesUSD: "1", tvlUSD: "999" }],
        },
      },
    });
    const p = await fetchPool(130, "0xPOOL");
    expect(p?.liquidity).toBe(123456789012345n);
    expect(p?.tick).toBe(-276324);
    expect(p?.currency0).toBe(NATIVE_ADDRESS);
    expect(p?.days).toEqual([{ date: 1700000000, volumeUsd: 100, feesUsd: 1, tvlUsd: 999 }]);
  });

  it("returns null when the pool is absent", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "k");
    mockFetch({ data: { pool: null } });
    expect(await fetchPool(130, "0xpool")).toBeNull();
  });
});
