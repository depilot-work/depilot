import { afterEach, describe, expect, it, vi } from "vitest";
import { discoverPools, MAX_LP_FEE } from "./discover";

// Real hookless USDC/USDT0 V4 pool (Unichain) — its poolId lets tickSpacing be recovered to 1.
const USDC = "0x078D782b760474a361dDA0AF3839290b0EF57AD6";
const USDT0 = "0x9151434b16b9763660705744891fA906F660EcC5";
const USDC_USDT0_ID = "0x77ea9d2be50eb3e82b62db928a1bcc573064dd2a14f5026847e755518c8659c9";

const v4NodeId = (poolId: string) => btoa(`V4Pool:BASE_${poolId}`);

// ExploreStats with NO V4 entries — the Base failure mode (top-N is all V2/V3).
const EXPLORE_NO_V4 = { stats: { poolStats: [{ id: "0x" + "ab".repeat(20), protocolVersion: "V3" }] } };

// topV4Pools returns the version-native V4 pool ExploreStats missed.
const TOP_V4 = {
  data: {
    topV4Pools: [
      {
        id: v4NodeId(USDC_USDT0_ID),
        feeTier: 100,
        totalLiquidity: { value: 600_000 },
        // symbols that pass the anchored stable regex on Base (whose allowlist lacks these Unichain
        // addresses); tickSpacing recovery keys on the addresses, so relabelling is harmless.
        token0: { address: USDC, symbol: "USDC", decimals: 6 },
        token1: { address: USDT0, symbol: "USDT", decimals: 6 },
      },
    ],
  },
};

afterEach(() => vi.unstubAllGlobals());

describe("discoverPools gateway fallback (Base)", () => {
  it("falls back to topV4Pools when ExploreStats returns no V4", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL) => {
        const u = String(url);
        if (u.includes("/v1/graphql")) return new Response(JSON.stringify(TOP_V4), { status: 200 });
        return new Response(JSON.stringify(EXPLORE_NO_V4), { status: 200 }); // ExploreStats
      }),
    );

    const { source, pools } = await discoverPools(8453, { stableOnly: true, minTvlUsd: 1_000 });

    expect(source).toBe("gateway");
    expect(pools).toHaveLength(1);
    expect(pools[0].poolId).toBe(USDC_USDT0_ID);
    expect(pools[0].tickSpacing).toBe(1);
    // both surfaces were queried: ExploreStats first (empty), then the topV4Pools fallback
    const calls = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]));
    expect(calls.some((u) => u.includes("ExploreStats"))).toBe(true);
    expect(calls.some((u) => u.includes("/v1/graphql"))).toBe(true);
  });
});

describe("discoverPools reports where it looked", () => {
  it("names both gateway surfaces on a successful fallback", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL) =>
        String(url).includes("/v1/graphql")
          ? new Response(JSON.stringify(TOP_V4), { status: 200 })
          : new Response(JSON.stringify(EXPLORE_NO_V4), { status: 200 }),
      ),
    );
    const { tried } = await discoverPools(8453, { stableOnly: true, minTvlUsd: 1_000 });
    expect(tried).toEqual(["explore", "topV4"]);
  });

  it("still names them when everything comes back empty — the live Base case", async () => {
    // ExploreStats has no V4 for Base and the v4-native list answers null. Without `tried` the UI
    // could only say "no pools found", which reads as a bug rather than an absence upstream.
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL) =>
        String(url).includes("/v1/graphql")
          ? new Response(JSON.stringify({ data: { topV4Pools: null } }), { status: 200 })
          : new Response(JSON.stringify(EXPLORE_NO_V4), { status: 200 }),
      ),
    );
    const { pools, tried } = await discoverPools(8453, { stableOnly: true, minTvlUsd: 1_000 });
    expect(pools).toEqual([]);
    expect(tried).toEqual(["explore", "topV4"]);
  });

  it("reports nothing tried on a chain with no discovery source", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const { source, tried } = await discoverPools(1301);
    expect(source).toBe("none");
    expect(tried).toEqual([]);
  });
});

// Base regained a subgraph after losing both gateway surfaces (ExploreStats reports 0 V4 for it and
// the v4-native fallback started answering null). These pin the preference order and, more
// importantly, that a sick subgraph costs latency rather than availability.
const SUBGRAPH_POOLS = {
  data: {
    pools: [
      {
        id: USDC_USDT0_ID,
        feeTier: "100",
        tickSpacing: "1",
        hooks: "0x0000000000000000000000000000000000000000",
        totalValueLockedUSD: "24783",
        token0: { id: USDC, symbol: "USDC", decimals: "6" },
        token1: { id: USDT0, symbol: "USDT", decimals: "6" },
        poolDayData: [],
      },
    ],
  },
};

describe("discoverPools with a configured subgraph (Base)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("prefers the subgraph and never touches the gateway when it answers", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "test-key");
    const fetchMock = vi.fn(async (url: string | URL) =>
      String(url).includes("gateway.thegraph.com")
        ? new Response(JSON.stringify(SUBGRAPH_POOLS), { status: 200 })
        : new Response(JSON.stringify(EXPLORE_NO_V4), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const { source, pools, tried } = await discoverPools(8453, { stableOnly: true, minTvlUsd: 1_000 });
    expect(source).toBe("subgraph");
    expect(pools).toHaveLength(1);
    expect(tried).toEqual(["subgraph"]);
    expect(fetchMock.mock.calls.every((c) => String(c[0]).includes("gateway.thegraph.com"))).toBe(true);
  });

  it("falls through to the gateway when the subgraph is unhealthy", async () => {
    // The live Unichain behaviour: the indexer goes stale, the query throws, and the chain keeps
    // working through the gateway — availability must not depend on one indexer's health.
    vi.stubEnv("THEGRAPH_API_KEY", "test-key");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL) => {
        const u = String(url);
        if (u.includes("gateway.thegraph.com"))
          return new Response(JSON.stringify({ errors: [{ message: "bad indexers" }] }), { status: 200 });
        if (u.includes("/v1/graphql")) return new Response(JSON.stringify(TOP_V4), { status: 200 });
        return new Response(JSON.stringify(EXPLORE_NO_V4), { status: 200 });
      }),
    );

    const { source, pools, tried } = await discoverPools(8453, { stableOnly: true, minTvlUsd: 1_000 });
    expect(source).toBe("gateway");
    expect(pools).toHaveLength(1);
    expect(tried).toEqual(["subgraph", "explore", "topV4"]);
  });
})

describe("discoverPools drops fee traps (task_119)", () => {
  // Real Base subgraph rows (2026-09-19): USDe/USDC at 840000 (84 %) with a 748 % "APR", and the
  // honest USDC/USDbC pool beside it. Both hash to their ids, so the fee is the PoolKey fee, not an
  // effective one — a trap, not a reporting artefact.
  const USDE = "0x5d3a1ff2b6bab83b63cd9ad0787074081a52ef34";
  const USDC_BASE = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
  const USDBC = "0xd9aaec86b65d86f6a7b5b1b0c42ffa531710b6ca";
  const row = (id: string, t0: string, t1: string, feeTier: string, tickSpacing: string, tvl: string) => ({
    id,
    feeTier,
    tickSpacing,
    hooks: "0x0000000000000000000000000000000000000000",
    totalValueLockedUSD: tvl,
    token0: { id: t0, symbol: "A", decimals: "6" },
    token1: { id: t1, symbol: "B", decimals: "6" },
    poolDayData: [{ feesUSD: "59" }, { feesUSD: "0" }],
  });

  it("keeps a real tier and drops an 84 % pool, counting the drop", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "k");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { poolIdOf } = await import("@/lib/planner/allocate");
    const ZERO = "0x0000000000000000000000000000000000000000";
    const trap = poolIdOf({ currency0: USDE, currency1: USDC_BASE, fee: 840000, tickSpacing: 16800, hooks: ZERO });
    const real = poolIdOf({ currency0: USDC_BASE, currency1: USDBC, fee: 6, tickSpacing: 1, hooks: ZERO });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            data: {
              pools: [row(trap, USDE, USDC_BASE, "840000", "16800", "2897"), row(real, USDC_BASE, USDBC, "6", "1", "21960")],
            },
          }),
          { status: 200 },
        ),
      ),
    );
    const { pools, source } = await discoverPools(8453, { stableOnly: false });
    expect(source).toBe("subgraph");
    expect(pools.map((p) => p.poolId)).toEqual([real]);
    expect(pools[0].fee).toBeLessThanOrEqual(MAX_LP_FEE);
    const events = warn.mock.calls.map((c) => JSON.parse(String(c[0]))).filter((e) => e.evt === "discovery.fee.rejected");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ evt: "discovery.fee.rejected", chainId: 8453, source: "subgraph", dropped: 1, kept: 1, maxFee: MAX_LP_FEE });
    expect(typeof events[0].t).toBe("number");
    warn.mockRestore();
    vi.unstubAllEnvs();
  });

  it("says nothing when nothing was dropped", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "k");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { poolIdOf } = await import("@/lib/planner/allocate");
    const real = poolIdOf({ currency0: USDC_BASE, currency1: USDBC, fee: 6, tickSpacing: 1, hooks: "0x0000000000000000000000000000000000000000" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ data: { pools: [row(real, USDC_BASE, USDBC, "6", "1", "21960")] } }), { status: 200 })));
    const { pools } = await discoverPools(8453, { stableOnly: false });
    expect(pools).toHaveLength(1);
    expect(warn.mock.calls.map((c) => String(c[0])).filter((l) => l.includes("discovery.fee.rejected"))).toEqual([]);
    warn.mockRestore();
    vi.unstubAllEnvs();
  });
});

describe("discoverPools names how each source answered (task_120)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("records a subgraph timeout as an error outcome, and the empty gateway surfaces as empty", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "k");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL) => {
        const u = String(url);
        if (u.includes("gateway.thegraph.com")) throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
        if (u.includes("/v1/graphql")) return new Response(JSON.stringify({ data: { topV4Pools: null } }), { status: 200 });
        return new Response(JSON.stringify(EXPLORE_NO_V4), { status: 200 });
      }),
    );
    const r = await discoverPools(8453, { stableOnly: true });
    expect(r.source).toBe("gateway");
    expect(r.pools).toEqual([]);
    // The wire field keeps its shape…
    expect(r.tried).toEqual(["subgraph", "explore", "topV4"]);
    // …and the log field says what happened at each stop.
    expect(r.probes.map(({ ms, ...p }) => p)).toEqual([
      { source: "subgraph", outcome: "error", detail: "TimeoutError" },
      { source: "explore", outcome: "empty" },
      { source: "topV4", outcome: "empty" },
    ]);
    expect(r.probes.every((p) => Number.isInteger(p.ms) && p.ms >= 0)).toBe(true);
  });

  it("compacts a gateway error message into the detail", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "k");
    const long = `bad indexers: {${"0xabc: Unavailable(no status: failed to get indexing progress), ".repeat(4)}}`;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL) => {
        const u = String(url);
        if (u.includes("gateway.thegraph.com")) return new Response(JSON.stringify({ errors: [{ message: long }] }), { status: 200 });
        if (u.includes("/v1/graphql")) return new Response(JSON.stringify(TOP_V4), { status: 200 });
        return new Response(JSON.stringify(EXPLORE_NO_V4), { status: 200 });
      }),
    );
    const r = await discoverPools(8453, { stableOnly: true });
    expect(r.source).toBe("gateway");
    expect(r.probes[0]).toMatchObject({ source: "subgraph", outcome: "error" });
    expect(r.probes[0].detail!.startsWith("bad indexers: {0xabc")).toBe(true);
    expect(r.probes[0].detail!.length).toBeLessThanOrEqual(120);
    expect(r.probes[2]).toMatchObject({ source: "topV4", outcome: "ok" });
  });
});
