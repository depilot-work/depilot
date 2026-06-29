import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchGatewayStablePools } from "./exploreGateway";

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
    ],
  },
};

afterEach(() => vi.unstubAllGlobals());

describe("fetchGatewayStablePools", () => {
  it("keeps only hookless stable/stable V4 pools and recovers tickSpacing from the poolId", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(FIXTURE), { status: 200 })));

    const pools = await fetchGatewayStablePools(130, { minTvlUsd: 1_000 });

    expect(pools).toHaveLength(1);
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
