import { afterEach, describe, expect, it, vi } from "vitest";
import type { Address } from "viem";
import { fetchGatewayPool, fetchGatewayPoolAprs, fetchGatewayStablePools, fetchTopV4Pools, resolvePoolKeyParams } from "./exploreGateway";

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
    // ExploreStats only carries a 1-day volume, so any APR it yields is a single-day figure.
    expect(p.aprWindowDays).toBe(1);
  });

  it("labels the APR window as 24h when a volume produces a non-zero APR", async () => {
    const fixture = {
      stats: {
        poolStats: [
          {
            id: USDC_USDT0_ID,
            protocolVersion: "V4",
            feeTier: 100,
            hook: { address: "" },
            totalLiquidity: { value: 1_000_000 },
            volume1Day: { value: 10_000_000 },
            token0: gwToken(USDC, "USDC"),
            token1: gwToken(USDT0, "USDT0"),
          },
        ],
      },
    };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(fixture), { status: 200 })));

    const [p] = await fetchGatewayStablePools(130, { minTvlUsd: 1_000 });
    // dailyFees = 10e6 * 100/1e6 = 1000; 1000 / 1e6 * 365 * 100 = 36.5%
    expect(p.aprPct).toBeCloseTo(36.5, 6);
    expect(p.aprWindowDays).toBe(1);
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
    expect(p.aprWindowDays).toBeUndefined(); // …so there is no window to label either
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

// Real ExploreStats rows captured 2026-07-28. `gatewayFee` is what the endpoint reported; the
// expectation is the PoolKey that actually hashes to the poolId. On Ethereum/Arbitrum/Base the two
// diverge — the gateway reports an *effective* fee — which is what used to drop ~80% of the pools
// on those chains, leaving Arbitrum Stable and Base Stable empty in the create wizard.
const NATIVE: Address = "0x0000000000000000000000000000000000000000";
const USDC_MAINNET: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const USDC_ARBITRUM: Address = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831";

describe("resolvePoolKeyParams", () => {
  it("sweeps the fee down from an effective fee whose PoolKey fee is itself non-standard (task_105)", () => {
    // Live mainnet explore-gateway rows, 2026-09-16. Each is what the gateway calls a stable pool and
    // reported with a fee no tier list contains; until the third probe every one was dropped as
    // "hooked", which is why the mainnet stable shelf showed one pool of eight.
    const USDS = "0xdC035D45d973E3EC169d2276DDab16f1e407384F";
    const PYUSD = "0x6c3ea9036406852006290770BEdFcAbA0e23A0e8";
    const USDT = "0xdAC17F958D2ee523a2206206994597C13D831ec7";
    expect(resolvePoolKeyParams("0x3b1b1f2e775a6db1664f8e7d59ad568605ea2406312c11aef03146c0cf89d5b9", USDT, USDS, 6)).toEqual({ fee: 5, tickSpacing: 1 });
    expect(resolvePoolKeyParams("0xe63e32b2ae40601662f760d6bf5d771057324fbd97784fe1d3717069f7b75d45", PYUSD, USDS, 6)).toEqual({ fee: 5, tickSpacing: 1 });
    expect(resolvePoolKeyParams("0x0fb0e40cec3bb23e13abc585958a93c796fbea56955e19a23727a716a0423239", USDC_MAINNET, USDT, 9)).toEqual({ fee: 7, tickSpacing: 1 });
  });

  // A full key-recovery sweep (~14k keccaks). 0.6 s bare on Node 20 and 24 alike; under v8 coverage
  // 1.7 s on Node 20 but 5.1 s on Node 24 (V8 13.6 instruments the hot loop far more heavily) — past
  // vitest's 5 s default. The budget is for the instrumentation, not the code (task_160).
  it("still answers null for a key outside every probe (Base ETH/jUSDC 900100/18000)", { timeout: 20_000 }, () => {
    expect(
      resolvePoolKeyParams("0x45b5071121b28bd8945d169f63ab834860a741f523c85d8df17032ffd9523ced", NATIVE, "0x944766f715b51967e56afde5f0aa76ceacc9e7f9", 900100),
    ).toBeNull();
  });

  it("recovers the static tier when the gateway reports an effective fee", () => {
    // mainnet ETH/USDC, ~$34M TVL — reported as 3499, actually the 0.30% tier
    expect(
      resolvePoolKeyParams(
        "0xdce6394339af00981949f5f3baf27e3610c76326a700af57e4b3e3ae4977f78d",
        NATIVE,
        USDC_MAINNET,
        3499,
      ),
    ).toEqual({ fee: 3000, tickSpacing: 60 });

    // Arbitrum ETH/USDC, ~$3.9M TVL — reported as 625, actually the 0.05% tier
    expect(
      resolvePoolKeyParams(
        "0x864abca0a6202dba5b8868772308da953ff125b0f95015adbf89aaf579e903a8",
        NATIVE,
        USDC_ARBITRUM,
        625,
      ),
    ).toEqual({ fee: 500, tickSpacing: 10 });

    // mainnet ETH/USDT — reported as 20980, actually a 2% pool at spacing 400. Not a fee/spacing
    // pair any "canonical tier" shortcut would produce; it needs the full tier × spacing grid.
    expect(
      resolvePoolKeyParams(
        "0x6423caccdb2b6b9913b9c488ae9b0fba2440e0ddc14d2bc5de45e3ce4df57c2e",
        NATIVE,
        "0xdAC17F958D2ee523a2206206994597C13D831ec7",
        20980,
      ),
    ).toEqual({ fee: 20000, tickSpacing: 400 });

    // Arbitrum USDC/DAI — reported as 125, actually the 0.01% tier. This is why Arbitrum's Stable
    // list was empty: every stable pair there reports an effective fee.
    expect(
      resolvePoolKeyParams(
        "0x11a15ef8f07ae3fa4d725eef7a0cbf90643f6d08af7ed5e1c86725fedfe6bb89",
        USDC_ARBITRUM,
        "0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1",
        125,
      ),
    ).toEqual({ fee: 100, tickSpacing: 1 });
  });

  it("keeps a non-standard gateway fee that is already the PoolKey fee", () => {
    // mainnet USDE/USDC really is a fee-25 pool — no static tier would match it, so the gateway's
    // own value has to be tried first, ahead of the fallback sweep.
    expect(
      resolvePoolKeyParams(
        "0x56fc29b86900aa0afa6e20b020429bffba1105cfb45070492c67529b46eb48c1",
        "0x4c9EDD5852cd905f086C759E8383e09bff1E68B3",
        USDC_MAINNET,
        25,
      ),
    ).toEqual({ fee: 25, tickSpacing: 1 });
  });

  it("does not call a pool hooked just because its fee is odd: PYUSD/USDS is 5/1, hookless", () => {
    // This test used to assert null here, with the comment "hook-managed: no hooks=0 key reproduces
    // its poolId". That was the conclusion of a search that never tried fee 5 — the preimage
    // (PYUSD, USDS, 5, 1, hooks=0) hashes to exactly this id, so the pool is hookless and the
    // ~$44M it holds belongs on the shelf. A poolId has one preimage; a hit is proof, a miss is
    // only proof within the range searched (task_021 → task_105).
    expect(
      resolvePoolKeyParams(
        "0xe63e32b2ae40601662f760d6bf5d771057324fbd97784fe1d3717069f7b75d45",
        "0x6c3ea9036406852006290770BEdFcAbA0e23A0e8",
        "0xdC035D45d973E3EC169d2276DDab16f1e407384F",
        6,
      ),
    ).toEqual({ fee: 5, tickSpacing: 1 });
  });

  it("returns null when the currencies do not belong to the pool", () => {
    expect(
      resolvePoolKeyParams(
        "0x864abca0a6202dba5b8868772308da953ff125b0f95015adbf89aaf579e903a8",
        NATIVE,
        USDC_MAINNET,
        625,
      ),
    ).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// fetchGatewayPoolAprs — the by-poolId lookup behind the position card's APR on chains with no
// healthy V4 analytics subgraph (task_056). It is the discovery reader with every discovery filter
// removed, and each of those removals is a behaviour worth pinning: a manager's pool has to be
// findable here whatever it trades and however small it is.
// ---------------------------------------------------------------------------------------------

describe("fetchGatewayPoolAprs", () => {
  afterEach(() => vi.unstubAllGlobals());

  const ETH_USDC_ARB = "0x864abca0a6202dba775b9d60ac017c5b1b6b8b0b8b0b8b0b8b0b8b0b8b0b8b0b";
  const TINY_ID = "0x" + "22".repeat(32);

  const aprFixture = {
    stats: {
      poolStats: [
        {
          id: ETH_USDC_ARB,
          protocolVersion: "V4",
          feeTier: 500,
          hook: { address: "" },
          totalLiquidity: { value: 4_000_000 },
          volume1Day: { value: 200_000_000 },
          token0: gwToken("0x0000000000000000000000000000000000000000", "ETH", 3000),
          token1: gwToken(USDC, "USDC"),
        },
        {
          // Dust, non-stable, and far below any discovery cutoff — still has to answer, because the
          // caller already holds a position in it and is asking about that specific pool.
          id: TINY_ID,
          protocolVersion: "V4",
          feeTier: 3000,
          hook: { address: "" },
          totalLiquidity: { value: 40 },
          volume1Day: { value: 4 },
          token0: gwToken("0x00000000000000000000000000000000000000aa", "FOO", 7),
          token1: gwToken(USDC, "USDC"),
        },
        {
          // V3 rows share the response and are keyed by a 20-byte address; they must never answer
          // for a bytes32 poolId.
          id: "0x1111111111111111111111111111111111111111",
          protocolVersion: "V3",
          feeTier: 500,
          totalLiquidity: { value: 9_000_000 },
          volume1Day: { value: 9_000_000 },
          token0: gwToken(USDC, "USDC"),
          token1: gwToken(USDT0, "USDT0"),
        },
      ],
    },
  };

  it("keys V4 pools by lowercase poolId and computes the same APR as discovery", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(aprFixture), { status: 200 })));

    const map = await fetchGatewayPoolAprs(42161);
    // dailyFees = 200e6 * 500/1e6 = 100_000; 100_000 / 4e6 * 365 * 100 = 912.5%
    expect(map[ETH_USDC_ARB.toLowerCase()]?.aprPct).toBeCloseTo(912.5, 6);
    expect(map[ETH_USDC_ARB.toLowerCase()]?.tvlUsd).toBe(4_000_000);
  });

  it("keeps pools every discovery filter would have dropped — dust, non-stable, unranked", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(aprFixture), { status: 200 })));
    expect(await fetchGatewayPoolAprs(42161)).toHaveProperty(TINY_ID.toLowerCase());
  });

  it("never answers for a non-V4 pool", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(aprFixture), { status: 200 })));
    const map = await fetchGatewayPoolAprs(42161);
    expect(map["0x1111111111111111111111111111111111111111"]).toBeUndefined();
    expect(Object.keys(map)).toHaveLength(2);
  });

  it("returns {} without a request for a chain the gateway does not serve", async () => {
    vi.stubGlobal("fetch", vi.fn());
    expect(await fetchGatewayPoolAprs(1301)).toEqual({});
    expect((globalThis.fetch as ReturnType<typeof vi.fn>).mock?.calls?.length ?? 0).toBe(0);
  });

  it("throws on an upstream error rather than reporting no APR anywhere", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("nope", { status: 503 })));
    await expect(fetchGatewayPoolAprs(42161)).rejects.toThrow(/explore gateway 503/);
  });
});

// task_189: the per-pool record that made the gateway the primary source for the pool page and the
// fee bars. Shape recorded from the live gateway (Arbitrum ETH/USDC 500, 2026-10-22).
describe("fetchGatewayPool", () => {
  const ETH_USDC_ID = "0x864abca0a6202dba5b8868772308da953ff125b0f95015adbf89aaf579e903a8";
  const ARB_USDC = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831";
  const DAY = 86_400;
  const T = 1_792_627_200; // 2026-10-22 00:00Z
  const record = (over: Record<string, unknown> = {}) => ({
    data: {
      v4Pool: {
        poolId: ETH_USDC_ID,
        feeTier: 625,
        tickSpacing: 10,
        createdAtTimestamp: 1_738_198_556,
        txCount: 5_169_365,
        totalLiquidity: { value: 6_969_894.74 },
        volume24h: { value: 2_461_551.22 },
        hook: null,
        token0: { address: null, symbol: "ETH", decimals: 18 },
        token1: { address: ARB_USDC, symbol: "USDC", decimals: 6 },
        token0Supply: 1256.96,
        token1Supply: 3_919_604.89,
        historicalVolume: Array.from({ length: 30 }, (_, i) => ({ timestamp: T - (29 - i) * DAY, value: 1_000_000 + i })),
        ...over,
      },
    },
  });
  const stub = (body: unknown, status = 200) => {
    const fn = vi.fn(async () => new Response(JSON.stringify(body), { status }));
    vi.stubGlobal("fetch", fn);
    return fn;
  };

  it("reads the pool, verifies the PoolKey fee behind the effective one, and keeps 14 days newest first", async () => {
    const fn = stub(record());
    const p = await fetchGatewayPool(42161, ETH_USDC_ID.toUpperCase().replace("0X", "0x"));
    expect(p).toMatchObject({
      poolId: ETH_USDC_ID,
      currency0: "0x0000000000000000000000000000000000000000",
      symbol0: "ETH",
      decimals0: 18,
      feeTier: 625,
      fee: 500, // 625 is the effective fee; the poolId reproduces 500/10
      tickSpacing: 10,
      hooks: "0x0000000000000000000000000000000000000000",
      txCount: 5_169_365,
      createdAt: 1_738_198_556,
      tvlToken0: 1256.96,
    });
    expect(p!.aprPct).toBeCloseTo(((2_461_551.22 * 0.000625) / 6_969_894.74) * 365 * 100, 9);
    expect(p!.days).toHaveLength(14);
    expect(p!.days[0]).toEqual({ date: T, volumeUsd: 1_000_029, feesUsd: 1_000_029 * 0.000625 });
    expect(p!.days[13].date).toBe(T - 13 * DAY);
    // One POST to the interface GraphQL, the poolId lowercased, with the gateway's headers.
    const [url, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain("/v1/graphql");
    expect(JSON.parse(String(init.body)).variables).toEqual({ chain: "ARBITRUM", poolId: ETH_USDC_ID });
  });

  it("answers null for a pool the gateway does not know — a null pool beside a GraphQL error", async () => {
    stub({ data: { v4Pool: null }, errors: [{ message: "internal server error" }] });
    expect(await fetchGatewayPool(42161, ETH_USDC_ID)).toBeNull();
  });

  it("answers null, without a request, off the gateway's chains or for a non-V4 id", async () => {
    const fn = stub(record());
    expect(await fetchGatewayPool(1301, ETH_USDC_ID)).toBeNull();
    expect(await fetchGatewayPool(42161, "0x" + "ab".repeat(20))).toBeNull();
    expect(fn).not.toHaveBeenCalled();
  });

  it("throws on a transport failure — 'did not answer' is not 'not listed'", async () => {
    stub({}, 503);
    await expect(fetchGatewayPool(42161, ETH_USDC_ID)).rejects.toThrow("explore gateway 503");
  });

  it("leaves the fee out when no key reproduces the poolId, rather than print the effective one", async () => {
    stub(record({ poolId: "0x" + "12".repeat(32) }));
    const p = await fetchGatewayPool(42161, "0x" + "12".repeat(32));
    expect(p?.fee).toBeUndefined();
    expect(p?.tickSpacing).toBe(10);
  });
});
