import { afterEach, describe, expect, it, vi } from "vitest";
import { carryBackfill, discoverPools, MAX_LP_FEE } from "./discover";
import type { PoolCandidate } from "./pools";
import { poolIdOf } from "@/lib/planner/allocate";

// The price map discovery values subgraph rows with (task_126) — /api/prices' cache in production,
// a fixture here. `prices.map` is swapped per test; lowercase keys, as the gateway produces them.
const prices = vi.hoisted(() => ({ map: {} as Record<string, number> }));
vi.mock("@/lib/server/tokenPrices", () => ({ tokenPricesUsd: async () => prices.map }));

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

afterEach(() => {
  vi.unstubAllGlobals();
  prices.map = {};
});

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
        totalValueLockedToken0: "12000",
        totalValueLockedToken1: "12783",
        token0: { id: USDC, symbol: "USDC", decimals: "6" },
        token1: { id: USDT0, symbol: "USDT", decimals: "6" },
        poolDayData: [],
      },
    ],
  },
};

describe("discoverPools with a configured subgraph (Base)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("prefers the subgraph and does not fall through to the gateway when it answers", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "test-key");
    prices.map = { [USDC.toLowerCase()]: 1, [USDT0.toLowerCase()]: 1 };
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
    expect(pools[0].tvlUsd).toBe(24_783);
    // ExploreStats is read once for the negative-TVL backfill (task_126); the v4-native fallback never.
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("/v1/graphql"))).toBe(false);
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
    totalValueLockedToken0: String(Number(tvl) / 2),
    totalValueLockedToken1: String(Number(tvl) / 2),
    token0: { id: t0, symbol: "A", decimals: "6" },
    token1: { id: t1, symbol: "B", decimals: "6" },
    poolDayData: [{ feesUSD: "59" }, { feesUSD: "0" }],
  });

  it("keeps a real tier and drops an 84 % pool, counting the drop", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "k");
    prices.map = { [USDE]: 1, [USDC_BASE]: 1, [USDBC]: 1 };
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
    prices.map = { [USDC_BASE]: 1, [USDBC]: 1 };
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

describe("discoverPools values the subgraph shelf itself (task_126)", () => {
  const ZERO = "0x0000000000000000000000000000000000000000";
  const WETH = "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2";
  const LINK = "0x514910771af9ca656af840dff83e8264ecf986ca";
  const USDC1 = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
  const USDT1 = "0xdac17f958d2ee523a2206206994597c13d831ec7";
  const USDS = "0xdc035d45d973e3ec169d2276ddab16f1e407384f";
  // A token per trap / artefact, address-sorted above USDC so USDC stays token0.
  const junk = (i: number) => `0xf${i.toString(16).padStart(39, "0")}`;
  const ETH_LINK = poolIdOf({ currency0: ZERO, currency1: LINK, fee: 3000, tickSpacing: 60, hooks: ZERO });
  const USDT_USDS = poolIdOf({ currency0: USDT1, currency1: USDS, fee: 5, tickSpacing: 1, hooks: ZERO });

  type Row = { id: string; feeTier: string; tickSpacing: string; hooks: string; totalValueLockedUSD: string; totalValueLockedToken0: string; totalValueLockedToken1: string; token0: object; token1: object };
  const row = (c0: string, s0: string, c1: string, s1: string, fee: number, spacing: number, usd: number, a0: number, a1: number): Row => ({
    id: poolIdOf({ currency0: c0 as `0x${string}`, currency1: c1 as `0x${string}`, fee, tickSpacing: spacing, hooks: ZERO }),
    feeTier: String(fee),
    tickSpacing: String(spacing),
    hooks: ZERO,
    totalValueLockedUSD: String(usd),
    totalValueLockedToken0: String(a0),
    totalValueLockedToken1: String(a1),
    token0: { id: c0, symbol: s0, decimals: "18" },
    token1: { id: c1, symbol: s1, decimals: "18" },
  });

  // Ethereum, 2026-09-22: 37 fee traps above $100M on the index's figure, 13 unpriced artefacts
  // above $31M, and ETH/LINK $23M below all of them — the 51st row of a 50-row window.
  const TRAPS = Array.from({ length: 37 }, (_, i) => row(USDC1, "USDC", junk(i), `TRAP${i}`, 840000, 16800, 2e8 + i, 1, 1));
  const ARTEFACTS = Array.from({ length: 13 }, (_, i) => row(USDC1, "USDC", junk(100 + i), `ART${i}`, 3000, 60, 5e7 + i, 1, 1e9));
  const REAL = row(ZERO, "ETH", LINK, "LINK", 3000, 60, 23_127_288, 2000, 1_000_000);

  // A subgraph that honours what the query asks for — `feeTier_lte`, `first`, `id_in` — over a fixed
  // set of rows, so the test pins the query as much as the code that reads the answer.
  function subgraph(rows: Row[]) {
    return (body: string) => {
      const q = JSON.parse(body).query as string;
      const ids = q.match(/id_in: (\[[^\]]*\])/);
      if (ids) {
        const want = new Set(JSON.parse(ids[1]) as string[]);
        return { data: { pools: rows.filter((r) => want.has(r.id)).map((r) => ({ ...r, poolDayData: [] })) } };
      }
      const cap = q.match(/feeTier_lte: "(\d+)"/);
      const first = Number(q.match(/first: (\d+)/)![1]);
      const window = rows
        .filter((r) => !cap || Number(r.feeTier) <= Number(cap[1]))
        .filter((r) => Number(r.totalValueLockedUSD) >= Number(q.match(/totalValueLockedUSD_gte: "(\d+)"/)?.[1] ?? -Infinity))
        .sort((a, b) => Number(b.totalValueLockedUSD) - Number(a.totalValueLockedUSD))
        .slice(0, first);
      return { data: { pools: window } };
    };
  }
  const exploreStats = (pools: object[]) => ({ stats: { poolStats: pools } });
  function stubFetch(rows: Row[], explore: object = EXPLORE_NO_V4) {
    const answer = subgraph(rows);
    const fn = vi.fn(async (url: string | URL, init?: RequestInit) =>
      String(url).includes("gateway.thegraph.com")
        ? new Response(JSON.stringify(answer(String(init?.body))), { status: 200 })
        : new Response(JSON.stringify(explore), { status: 200 }),
    );
    vi.stubGlobal("fetch", fn);
    return fn;
  }

  afterEach(() => vi.unstubAllEnvs());

  it("finds the real pool under 37 fee traps and 13 unpriced artefacts, and names what it rejected", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "k");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    prices.map = { [WETH]: 4000, [LINK]: 15, [USDC1]: 1 };
    stubFetch([...TRAPS, ...ARTEFACTS, REAL]);

    const r = await discoverPools(1, { stableOnly: false });
    expect(r.source).toBe("subgraph");
    expect(r.pools.map((p) => `${p.symbol0}/${p.symbol1}`)).toEqual(["ETH/LINK"]);
    expect(r.pools[0].tvlUsd).toBe(2000 * 4000 + 1_000_000 * 15);

    const events = warn.mock.calls.map((c) => JSON.parse(String(c[0])));
    // The traps never reach the window any more, so the control after the query drops nothing.
    expect(events.filter((e) => e.evt === "discovery.fee.rejected")).toEqual([]);
    const tvl = events.filter((e) => e.evt === "discovery.tvl.rejected");
    expect(tvl).toHaveLength(1);
    expect(tvl[0]).toMatchObject({ chainId: 1, source: "subgraph", reason: "unpriced", dropped: 13, kept: 1 });
    expect(tvl[0].pools).toHaveLength(10);
    expect(tvl[0].pools[0]).toMatch(/^USDC\/ART12 0x/);
    warn.mockRestore();
  });

  it("puts a negative-balance pool the gateway knows back on the shelf, with the gateway's TVL", async () => {
    // USDT/USDS 5 on Ethereum: −51.5T USDT in the index, $50.2M on the gateway. The index orders it
    // last, so it is not in the window at all: it is found by asking about the gateway's pools by id.
    vi.stubEnv("THEGRAPH_API_KEY", "k");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    prices.map = { [USDT1]: 1, [USDS]: 1, [USDC1]: 1 };
    const USDC_USDT = row(USDC1, "USDC", USDT1, "USDT", 100, 1, 3_000_000, 1_500_000, 1_500_000);
    const NEG = row(USDT1, "USDT", USDS, "USDS", 5, 1, -51535231691181.54, -51535292681436.4, 61041151.33);
    const gatewayRow = {
      id: USDT_USDS,
      protocolVersion: "V4",
      feeTier: 5,
      totalLiquidity: { value: 50_200_000 },
      volume1Day: { value: 1_000_000 },
      token0: { address: USDT1, symbol: "USDT", decimals: 6, price: { value: 1 } },
      token1: { address: USDS, symbol: "USDS", decimals: 18, price: { value: 1 } },
    };
    // Two hundred dust pools fill the window above it, as a thousand do on Ethereum.
    const DUST = Array.from({ length: 200 }, (_, i) => row(USDC1, "USDC", USDT1, "USDT", 1000 + i, 1, 2, 1, 1));
    const fn = stubFetch([USDC_USDT, ...DUST, NEG], exploreStats([gatewayRow]));

    const r = await discoverPools(1, { stableOnly: true });
    expect(r.source).toBe("subgraph");
    expect(r.pools.map((p) => [`${p.symbol0}/${p.symbol1}`, p.tvlUsd, p.source])).toEqual([
      ["USDT/USDS", 50_200_000, "gateway"],
      ["USDC/USDT", 3_000_000, "subgraph"],
    ]);
    expect(r.pools[0]).toMatchObject({ fee: 5, tickSpacing: 1 });
    // It was asked about by id — the one way a row the index orders last can be found.
    const bodies = fn.mock.calls.filter((c) => String(c[0]).includes("thegraph")).map((c) => JSON.parse(String(c[1]?.body)).query as string);
    expect(bodies.some((q) => q.includes(`id_in: ["${USDT_USDS}"]`) && q.includes("totalValueLockedToken0"))).toBe(true);
    const tvl = warn.mock.calls.map((c) => JSON.parse(String(c[0]))).filter((e) => e.evt === "discovery.tvl.rejected");
    expect(tvl).toEqual([expect.objectContaining({ reason: "negative", dropped: 0, backfilled: 1, kept: 2 })]);
    warn.mockRestore();
  });

  it("logs a negative row in the window and goes without it when the gateway does not know it", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "k");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    prices.map = { [WETH]: 4000, [LINK]: 15, [USDC1]: 1 };
    // ETH/USDC 500: −5630 ETH in the index while its USD figure is a plausible $13.9M.
    const ETH_USDC = row(ZERO, "ETH", USDC1, "USDC", 500, 10, 13_866_795, -5630, 30_000_000);
    stubFetch([ETH_USDC, REAL]);

    const r = await discoverPools(1, { stableOnly: false });
    expect(r.pools.map((p) => p.poolId)).toEqual([ETH_LINK]);
    const tvl = warn.mock.calls.map((c) => JSON.parse(String(c[0]))).filter((e) => e.evt === "discovery.tvl.rejected");
    expect(tvl).toEqual([expect.objectContaining({ reason: "negative", dropped: 1, backfilled: 0, pools: [`ETH/USDC ${ETH_USDC.id}`] })]);
    warn.mockRestore();
  });

  it("keeps the shelf when the backfill fails, and says so", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "k");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    prices.map = { [WETH]: 4000, [LINK]: 15 };
    const answer = subgraph([REAL]);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL, init?: RequestInit) =>
        String(url).includes("gateway.thegraph.com")
          ? new Response(JSON.stringify(answer(String(init?.body))), { status: 200 })
          : new Response("", { status: 502 }),
      ),
    );
    const r = await discoverPools(1, { stableOnly: false });
    expect(r.source).toBe("subgraph");
    expect(r.pools.map((p) => p.poolId)).toEqual([ETH_LINK]);
    const failed = warn.mock.calls.map((c) => JSON.parse(String(c[0]))).filter((e) => e.evt === "discovery.tvl.backfill.failed");
    expect(failed).toEqual([expect.objectContaining({ chainId: 1, reason: "explore gateway 502" })]);
    // …and hands the reason to the route, which carries last cycle's backfilled rows over (task_157).
    expect(r.backfillFailed).toBe("explore gateway 502");
    warn.mockRestore();
  });
});

describe("carryBackfill (task_157)", () => {
  const row = (id: string, tvlUsd: number, source: "subgraph" | "gateway"): PoolCandidate =>
    ({ poolId: id as `0x${string}`, currency0: USDC, currency1: USDT0, fee: 100, tickSpacing: 1, hooks: USDC, tvlUsd, source }) as PoolCandidate;
  const sub2 = [row("0x01", 100e6, "subgraph"), row("0x02", 2_783, "subgraph")];
  const gw = [row("0x10", 50e6, "gateway"), row("0x11", 6.7e6, "gateway"), row("0x12", 4e6, "gateway")];

  it("puts the last subgraph snapshot's gateway rows back, by TVL", () => {
    const r = carryBackfill(sub2, { source: "subgraph", pools: [...sub2, ...gw] });
    expect(r.carried).toBe(3);
    expect(r.pools.map((p) => p.poolId)).toEqual(["0x01", "0x10", "0x11", "0x12", "0x02"]);
  });

  it("does not duplicate a pool the shelf already holds, nor carry the old subgraph rows", () => {
    const shelf = [...sub2, row("0x10", 49e6, "subgraph")];
    const r = carryBackfill(shelf, { source: "subgraph", pools: [row("0x03", 1e6, "subgraph"), ...gw] });
    expect(r.carried).toBe(2);
    expect(r.pools.filter((p) => p.poolId === "0x10")).toHaveLength(1);
    expect(r.pools.some((p) => p.poolId === "0x03")).toBe(false);
  });

  it("carries nothing without a snapshot, or from a whole gateway-fallback shelf", () => {
    expect(carryBackfill(sub2, undefined)).toEqual({ pools: sub2, carried: 0 });
    expect(carryBackfill(sub2, { source: "gateway", pools: gw })).toEqual({ pools: sub2, carried: 0 });
  });

  it("holds the shelf to `first`", () => {
    const r = carryBackfill(sub2, { source: "subgraph", pools: gw }, 3);
    expect(r.pools).toHaveLength(3);
    expect(r.carried).toBe(2);
  });
});
