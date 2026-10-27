import { afterEach, describe, expect, it, vi } from "vitest";
import { discoverPools, MAX_LP_FEE } from "./discover";
import { poolIdOf } from "@/lib/planner/allocate";

// The price map discovery values subgraph rows with (task_126) — /api/prices' cache in production,
// a fixture here. `prices.map` is swapped per test; lowercase keys, as the gateway produces them.
const prices = vi.hoisted(() => ({ map: {} as Record<string, number> }));
vi.mock("@/lib/server/tokenPrices", () => ({ tokenPricesUsd: async () => prices.map }));

// The on-chain known-pools source (task_195). Off unless a test turns it on, so the gateway and reserve
// suites below see the chain exactly as before; `states` answers per poolId, a thrown value is an RPC failure.
const chain = vi.hoisted(() => ({ readable: false, states: {} as Record<string, unknown> }));
vi.mock("@/lib/server/poolStateRpc", () => ({
  canReadPoolState: () => chain.readable,
  loadPoolStateRpc: async (_c: number, id: string) => {
    const st = chain.states[id.toLowerCase()];
    if (st instanceof Error) throw st;
    return st ?? null;
  },
}));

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
  chain.readable = false;
  chain.states = {};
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

describe("discoverPools with the subgraph in reserve (task_189)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("never asks the subgraph when the gateway answers, even with a key configured", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "test-key");
    const fetchMock = vi.fn(async (url: string | URL) => {
      const u = String(url);
      if (u.includes("gateway.thegraph.com")) return new Response(JSON.stringify(SUBGRAPH_POOLS), { status: 200 });
      if (u.includes("/v1/graphql")) return new Response(JSON.stringify(TOP_V4), { status: 200 });
      return new Response(JSON.stringify(EXPLORE_NO_V4), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const { source, pools, tried } = await discoverPools(8453, { stableOnly: true, minTvlUsd: 1_000 });
    expect(source).toBe("gateway");
    expect(pools).toHaveLength(1);
    expect(tried).toEqual(["explore", "topV4"]);
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("thegraph"))).toBe(false);
  });

  it("asks the subgraph only when both gateway surfaces come back empty", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "test-key");
    prices.map = { [USDC.toLowerCase()]: 1, [USDT0.toLowerCase()]: 1 };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL) => {
        const u = String(url);
        if (u.includes("gateway.thegraph.com")) return new Response(JSON.stringify(SUBGRAPH_POOLS), { status: 200 });
        if (u.includes("/v1/graphql")) return new Response(JSON.stringify({ data: { topV4Pools: null } }), { status: 200 });
        return new Response(JSON.stringify(EXPLORE_NO_V4), { status: 200 });
      }),
    );
    const { source, pools, tried } = await discoverPools(8453, { stableOnly: true, minTvlUsd: 1_000 });
    expect(source).toBe("subgraph");
    expect(pools[0].tvlUsd).toBe(24_783);
    expect(tried).toEqual(["explore", "topV4", "subgraph"]);
  });

  it("does not ask the subgraph without a key", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "");
    const fetchMock = vi.fn(async (url: string | URL) =>
      String(url).includes("/v1/graphql")
        ? new Response(JSON.stringify({ data: { topV4Pools: null } }), { status: 200 })
        : new Response(JSON.stringify(EXPLORE_NO_V4), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const { source, pools, tried } = await discoverPools(8453, { stableOnly: true });
    expect([source, pools, tried]).toEqual(["gateway", [], ["explore", "topV4"]]);
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("thegraph"))).toBe(false);
  });

  it("serves the reserve when ExploreStats fails, and throws the GATEWAY's error when the reserve fails too", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "test-key");
    prices.map = { [USDC.toLowerCase()]: 1, [USDT0.toLowerCase()]: 1 };
    let graph: object = SUBGRAPH_POOLS;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL) => {
        const u = String(url);
        if (u.includes("gateway.thegraph.com")) return new Response(JSON.stringify(graph), { status: 200 });
        if (u.includes("/v1/graphql")) return new Response(JSON.stringify({ data: { topV4Pools: null } }), { status: 200 });
        return new Response("", { status: 503 });
      }),
    );
    const r = await discoverPools(8453, { stableOnly: true, minTvlUsd: 1_000 });
    expect(r.source).toBe("subgraph");
    expect(r.probes[0]).toMatchObject({ source: "explore", outcome: "error", detail: "explore gateway 503" });

    graph = { errors: [{ message: "auth error: payment required for subsequent requests for this API key" }] };
    await expect(discoverPools(8453, { stableOnly: true, minTvlUsd: 1_000 })).rejects.toThrow("explore gateway 503");
  });
});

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
    // The wire field keeps its shape — the gateway first since task_189…
    expect(r.tried).toEqual(["explore", "topV4", "subgraph"]);
    // …and the log field says what happened at each stop.
    expect(r.probes.map(({ ms, ...p }) => p)).toEqual([
      { source: "explore", outcome: "empty" },
      { source: "topV4", outcome: "empty" },
      { source: "subgraph", outcome: "error", detail: "TimeoutError" },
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
        if (u.includes("/v1/graphql")) return new Response(JSON.stringify({ data: { topV4Pools: null } }), { status: 200 });
        return new Response(JSON.stringify(EXPLORE_NO_V4), { status: 200 });
      }),
    );
    const r = await discoverPools(8453, { stableOnly: true });
    expect(r.source).toBe("gateway");
    expect(r.probes[2]).toMatchObject({ source: "subgraph", outcome: "error" });
    expect(r.probes[2].detail!.startsWith("bad indexers: {0xabc")).toBe(true);
    expect(r.probes[2].detail!.length).toBeLessThanOrEqual(120);
  });
});

describe("discoverPools values the subgraph shelf itself (task_126)", () => {
  const ZERO = "0x0000000000000000000000000000000000000000";
  const WETH = "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2";
  const LINK = "0x514910771af9ca656af840dff83e8264ecf986ca";
  const USDC1 = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
  // A token per trap / artefact, address-sorted above USDC so USDC stays token0.
  const junk = (i: number) => `0xf${i.toString(16).padStart(39, "0")}`;
  const ETH_LINK = poolIdOf({ currency0: ZERO, currency1: LINK, fee: 3000, tickSpacing: 60, hooks: ZERO });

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

  it("logs a negative row in the window and goes without it", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "k");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    prices.map = { [WETH]: 4000, [LINK]: 15, [USDC1]: 1 };
    // ETH/USDC 500: −5630 ETH in the index while its USD figure is a plausible $13.9M.
    const ETH_USDC = row(ZERO, "ETH", USDC1, "USDC", 500, 10, 13_866_795, -5630, 30_000_000);
    stubFetch([ETH_USDC, REAL]);

    const r = await discoverPools(1, { stableOnly: false });
    expect(r.pools.map((p) => p.poolId)).toEqual([ETH_LINK]);
    const tvl = warn.mock.calls.map((c) => JSON.parse(String(c[0]))).filter((e) => e.evt === "discovery.tvl.rejected");
    expect(tvl).toEqual([expect.objectContaining({ reason: "negative", dropped: 1, pools: [`ETH/USDC ${ETH_USDC.id}`] })]);
    warn.mockRestore();
  });

});

describe("discoverPools falls back to known pools read on-chain (task_195)", () => {
  // The live Base case: ExploreStats has no V4, the interface GraphQL answers Forbidden (topV4 null).
  const emptyGateway = () =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL) =>
        String(url).includes("/v1/graphql")
          ? new Response(JSON.stringify({ data: { topV4Pools: null }, errors: [{ message: "Forbidden" }] }), { status: 200 })
          : new Response(JSON.stringify(EXPLORE_NO_V4), { status: 200 }),
      ),
    );
  const live = { sqrtPriceX96: 2n ** 96n, tick: 0, lpFee: 7, liquidity: 10n ** 12n };
  // The poolIds the 2026-10-27 StateView sweep read for these keys — the config must hash to them.
  const USDC_USDT_7 = "0xf13203ddbf2c9816a79b656a1a952521702715d92fea465b84ae2ed6e94a7f22";
  const DAI_USDC_500 = "0xe000cf0bb619e837a8efcfa287bb09f71f996c75ca76c3d19307fcfc9cd0716a";

  it("serves the live known pools when every listing is empty, and names the source", async () => {
    emptyGateway();
    chain.readable = true;
    chain.states = { [USDC_USDT_7]: live, [DAI_USDC_500]: live };
    const r = await discoverPools(8453, { stableOnly: true });
    expect(r.source).toBe("onchain");
    expect(r.tried).toEqual(["explore", "topV4", "onchain"]);
    expect(r.pools.map((p) => p.poolId)).toEqual([DAI_USDC_500, USDC_USDT_7]); // the list's order
    expect(r.pools[1]).toMatchObject({ symbol0: "USDC", symbol1: "USDT", fee: 7, tickSpacing: 1, source: "onchain" });
    expect(r.pools[1].tvlUsd).toBeUndefined();
  });

  it("drops a known pool with no active liquidity or no pool at all", async () => {
    emptyGateway();
    chain.readable = true;
    chain.states = { [USDC_USDT_7]: { ...live, liquidity: 0n } };
    const r = await discoverPools(8453, { stableOnly: true });
    expect(r.pools).toEqual([]);
    expect(r.probes.at(-1)).toMatchObject({ source: "onchain", outcome: "empty" });
  });

  it("moves on to the reserve when the chain does not answer", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "test-key");
    prices.map = { [USDC.toLowerCase()]: 1, [USDT0.toLowerCase()]: 1 };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL) => {
        const u = String(url);
        if (u.includes("gateway.thegraph.com")) return new Response(JSON.stringify(SUBGRAPH_POOLS), { status: 200 });
        if (u.includes("/v1/graphql")) return new Response(JSON.stringify({ data: { topV4Pools: null } }), { status: 200 });
        return new Response(JSON.stringify(EXPLORE_NO_V4), { status: 200 });
      }),
    );
    chain.readable = true;
    chain.states = { [DAI_USDC_500]: new Error("rpc 503") };
    const r = await discoverPools(8453, { stableOnly: true, minTvlUsd: 1_000 });
    expect(r.source).toBe("subgraph");
    expect(r.tried).toEqual(["explore", "topV4", "onchain", "subgraph"]);
    expect(r.probes[2]).toMatchObject({ source: "onchain", outcome: "error", detail: "rpc 503" });
    vi.unstubAllEnvs();
  });

  it("is not asked for the Volatile shelf", async () => {
    emptyGateway();
    chain.readable = true;
    chain.states = { [USDC_USDT_7]: live };
    const r = await discoverPools(8453, { stableOnly: false });
    expect(r.tried).toEqual(["explore", "topV4"]);
  });
});
