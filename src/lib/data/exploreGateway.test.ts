import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchGatewayStablePools, fetchTopV4Pools } from "./exploreGateway";

// Real Unichain USDC/USDT0 V4 pool — used to verify tickSpacing is recovered from the poolId.
const USDC = "0x078D782b760474a361dDA0AF3839290b0EF57AD6";
const USDT0 = "0x9151434b16b9763660705744891fA906F660EcC5";
const USDC_USDT0_ID = "0x77ea9d2be50eb3e82b62db928a1bcc573064dd2a14f5026847e755518c8659c9";

function gwToken(address: string, symbol: string, price = 1.0) {
  return { address, symbol, price: { value: price } };
}

const FIXTURE = {
  stats: {
    poolStats: [
      {
        id: USDC_USDT0_ID,
        protocolVersion: "V4",
        feeTier: 100,
        hook: { address: "" }, // hookless
        totalLiquidity: { value: 600_000 },
        token0: gwToken(USDC, "USDC"),
        token1: gwToken(USDT0, "USDT0"),
      },
      {
        id: "0x" + "11".repeat(32),
        protocolVersion: "V4",
        feeTier: 500,
        hook: { address: "0x1234000000000000000000000000000000000000" }, // hooked → excluded
        totalLiquidity: { value: 9_000_000 },
        token0: gwToken(USDC, "USDC"),
        token1: gwToken(USDT0, "USDT0"),
      },
      {
        id: "0x" + "22".repeat(32),
        protocolVersion: "V4",
        feeTier: 3000,
        hook: { address: "" },
        totalLiquidity: { value: 5_000_000 },
        token0: gwToken("0x4200000000000000000000000000000000000006", "WETH", 3000), // non-stable → excluded
        token1: gwToken(USDC, "USDC"),
      },
      {
        id: "0x" + "33".repeat(32),
        protocolVersion: "V3", // not V4 → excluded
        feeTier: 100,
        hook: { address: "" },
        totalLiquidity: { value: 8_000_000 },
        token0: gwToken(USDC, "USDC"),
        token1: gwToken(USDT0, "USDT0"),
      },
      {
        id: "0x" + "44".repeat(32),
        protocolVersion: "V4",
        feeTier: 100,
        hook: { address: "" },
        totalLiquidity: { value: 100 }, // below minTvl → excluded
        token0: gwToken(USDC, "USDC"),
        token1: gwToken(USDT0, "USDT0"),
      },
      {
        // Hookless, stable/stable, plenty of TVL — but the poolId matches no tickSpacing in range, so
        // resolveTickSpacing returns 0. Shipping it would hand the create flow a pool whose default
        // range computes to NaN. Must be dropped here, exactly as fetchTopV4Pools already does.
        id: "0x" + "55".repeat(32),
        protocolVersion: "V4",
        feeTier: 100,
        hook: { address: "" },
        totalLiquidity: { value: 7_000_000 },
        token0: gwToken(USDC, "USDC"),
        token1: gwToken(USDT0, "USDT0"),
      },
    ],
  },
};

afterEach(() => vi.unstubAllGlobals());

describe("fetchGatewayStablePools", () => {
  it("keeps only hookless stable/stable V4 pools and recovers tickSpacing from the poolId", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(FIXTURE), { status: 200 })));

    const pools = await fetchGatewayStablePools(130, { minTvlUsd: 1_000 });

    // Only the resolvable pool survives — never a candidate with tickSpacing 0.
    expect(pools).toHaveLength(1);
    expect(pools.every((x) => Number.isInteger(x.tickSpacing) && x.tickSpacing > 0)).toBe(true);
    const p = pools[0];
    expect(p.poolId).toBe(USDC_USDT0_ID);
    expect(p.source).toBe("gateway");
    expect(p.hooks).toBe("0x0000000000000000000000000000000000000000");
    expect(p.fee).toBe(100);
    expect(p.tickSpacing).toBe(1); // recovered by matching the poolId
    // currency0 < currency1 (USDC < USDT0), symbols aligned to the sorted order
    expect(BigInt(p.currency0) < BigInt(p.currency1)).toBe(true);
    expect([p.symbol0, p.symbol1].sort()).toEqual(["USDC", "USDT0"]);
  });

  it("returns [] for a chain the gateway does not serve", async () => {
    vi.stubGlobal("fetch", vi.fn());
    expect(await fetchGatewayStablePools(1301)).toEqual([]);
    expect((globalThis.fetch as ReturnType<typeof vi.fn>).mock?.calls?.length ?? 0).toBe(0);
  });
});

// topV4Pools ids are base64 "V4Pool:<CHAIN>_0x<poolId>". Encode fixtures the same way the gateway does.
const v4NodeId = (poolId: string) => btoa(`V4Pool:UNICHAIN_${poolId}`);
const gqlToken = (address: string, symbol: string, decimals = 6) => ({ address, symbol, decimals });

const TOP_V4_FIXTURE = {
  data: {
    topV4Pools: [
      {
        // real hookless USDC/USDT0 pool → tickSpacing recovered to 1 from the poolId
        id: v4NodeId(USDC_USDT0_ID),
        feeTier: 100,
        totalLiquidity: { value: 600_000 },
        token0: gqlToken(USDC, "USDC"),
        token1: gqlToken(USDT0, "USDT0"),
      },
      {
        // hooked/exotic: poolId never matches keccak(key, hooks=0) → tickSpacing 0 → skipped
        id: v4NodeId("0x" + "11".repeat(32)),
        feeTier: 500,
        totalLiquidity: { value: 9_000_000 },
        token0: gqlToken(USDC, "USDC"),
        token1: gqlToken(USDT0, "USDT0"),
      },
      {
        // below minTvl → excluded
        id: v4NodeId("0x" + "44".repeat(32)),
        feeTier: 100,
        totalLiquidity: { value: 100 },
        token0: gqlToken(USDC, "USDC"),
        token1: gqlToken(USDT0, "USDT0"),
      },
    ],
  },
};

describe("fetchTopV4Pools", () => {
  it("decodes the poolId, recovers tickSpacing, and keeps only hookless stable pools", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(TOP_V4_FIXTURE), { status: 200 })),
    );

    const pools = await fetchTopV4Pools(130, { minTvlUsd: 1_000, stableOnly: true });

    expect(pools).toHaveLength(1);
    const p = pools[0];
    expect(p.poolId).toBe(USDC_USDT0_ID); // base64 node id decoded to bytes32
    expect(p.source).toBe("gateway");
    expect(p.hooks).toBe("0x0000000000000000000000000000000000000000");
    expect(p.fee).toBe(100);
    expect(p.tickSpacing).toBe(1); // recovered by matching the poolId
    expect(p.aprPct).toBeUndefined(); // topV4Pools carries no volume
    expect(BigInt(p.currency0) < BigInt(p.currency1)).toBe(true);
  });

  it("returns [] for a chain with no gateway Chain enum, without fetching", async () => {
    vi.stubGlobal("fetch", vi.fn());
    expect(await fetchTopV4Pools(1301)).toEqual([]);
    expect((globalThis.fetch as ReturnType<typeof vi.fn>).mock?.calls?.length ?? 0).toBe(0);
  });

  it("never throws — returns [] on an upstream error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("nope", { status: 502 })));
    expect(await fetchTopV4Pools(8453)).toEqual([]);
  });
});
