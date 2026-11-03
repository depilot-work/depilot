import { afterEach, describe, expect, it, vi } from "vitest";
import type { Address } from "viem";
import { fetchGatewayPool, fetchGatewayPoolAprs, fetchGatewayPools, fetchGatewayStablePools, resolvePoolKeyParams } from "./exploreGateway";

// The Uniswap data API (data.v2 ListPools, task_222). Rows are shaped like the live answer of
// 2026-11-03: full enum names, tokens with checksummed addresses (native = address(0)), the pool's own
// feeTier/tickSpacing/hookAddress, `stats.apr` in percent, no prices and no data clock.

// Real Unichain USDC/USDT0 V4 pool: (USDC, USDT0, 100, 1, hooks=0) hashes to this id.
const USDC = "0x078D782b760474a361dDA0AF3839290b0EF57AD6";
const USDT0 = "0x9151434b16b9763660705744891fA906F660EcC5";
const USDC_USDT0_ID = "0x77ea9d2be50eb3e82b62db928a1bcc573064dd2a14f5026847e755518c8659c9";
const ZERO = "0x0000000000000000000000000000000000000000";

type Row = {
  pool: Record<string, unknown> & { poolId: string };
  stats?: Record<string, number>;
};
const tok = (address: string, symbol: string, decimals = 6) => ({ chainId: 130, address, symbol, decimals, name: symbol, type: "TOKEN_TYPE_ERC20" });
const row = (poolId: string, over: Partial<Row["pool"]> = {}, stats: Record<string, number> = { tvl: 600_000 }): Row => ({
  pool: { chainId: 130, poolId, token0: tok(USDC, "USDC"), token1: tok(USDT0, "USDT0"), protocolVersion: "PROTOCOL_VERSION_V4", tickSpacing: 1, feeTier: 100, effectiveFee: 100, hookAddress: ZERO, ...over },
  stats,
});
const page = (rows: Row[], nextPageToken?: string) => ({ pools: rows, ...(nextPageToken ? { page: { nextPageToken } } : { page: {} }) });
const answer = (body: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status }));
const bodies = (fn: ReturnType<typeof vi.fn>) => fn.mock.calls.map((c) => JSON.parse(String((c as unknown as [string, RequestInit])[1].body)));

const LIST = page([
  row(USDC_USDT0_ID),
  row("0x" + "11".repeat(32), { hookAddress: "0x1234000000000000000000000000000000000000" }, { tvl: 9_000_000 }), // hooked → excluded
  row("0x" + "22".repeat(32), { token0: tok("0x4200000000000000000000000000000000000006", "WETH", 18), feeTier: 3000, tickSpacing: 60 }, { tvl: 5_000_000 }), // non-stable
  row("0x" + "33".repeat(20), {}, { tvl: 8_000_000 }), // a 20-byte id is not a V4 pool
  row("0x" + "44".repeat(32), {}, { tvl: 100 }), // below minTvl
  // Hookless, stable/stable, plenty of TVL — but nothing reproduces the poolId. Shipping it would hand
  // the create flow a pool whose key is a guess.
  row("0x" + "55".repeat(32), {}, { tvl: 7_000_000 }),
  row("0x" + "66".repeat(32), { protocolVersion: "PROTOCOL_VERSION_V3" }, { tvl: 7_000_000 }), // a V3 row that slipped the filter
]);

afterEach(() => vi.unstubAllGlobals());

describe("fetchGatewayStablePools", () => {
  it("keeps only hookless stable/stable V4 pools whose reported key reproduces the poolId", async () => {
    vi.stubGlobal("fetch", answer(LIST));

    const pools = await fetchGatewayStablePools(130, { minTvlUsd: 1_000 });

    expect(pools).toHaveLength(1);
    const p = pools[0];
    expect(p.poolId).toBe(USDC_USDT0_ID);
    expect(p.source).toBe("gateway");
    expect(p.hooks).toBe(ZERO);
    expect(p.fee).toBe(100);
    expect(p.tickSpacing).toBe(1);
    expect(BigInt(p.currency0) < BigInt(p.currency1)).toBe(true);
    expect([p.symbol0, p.symbol1].sort()).toEqual(["USDC", "USDT0"]);
  });

  it("asks ListPools for hookless V4 by their full enum names, TVL-ordered", async () => {
    const fn = answer(LIST);
    vi.stubGlobal("fetch", fn);
    await fetchGatewayStablePools(130);
    const [url, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://entry-gateway.backend-prod.api.uniswap.org/data.v2.DataApiService/ListPools");
    expect(init.headers).toEqual({ "content-type": "application/json", "connect-protocol-version": "1" });
    expect(bodies(fn)[0]).toEqual({
      chainIds: [130],
      sort: { orderBy: "POOLS_ORDER_BY_TVL" },
      filter: { protocolVersions: ["PROTOCOL_VERSION_V4"], hooks: ZERO },
      page: { pageSize: 100 },
    });
  });

  it("takes the service's APR (percent) as the 24h fee APR", async () => {
    vi.stubGlobal("fetch", answer(page([row(USDC_USDT0_ID, {}, { tvl: 1_000_000, volume1d: 10_000_000, apr: 30.4 })])));
    const [p] = await fetchGatewayStablePools(130, { minTvlUsd: 1_000 });
    expect(p.aprPct).toBe(30.4);
    expect(p.aprWindowDays).toBe(1);
  });

  it("falls back to volume × charged fee over TVL when the service gives no APR", async () => {
    vi.stubGlobal("fetch", answer(page([row(USDC_USDT0_ID, {}, { tvl: 1_000_000, volume1d: 10_000_000 })])));
    const [p] = await fetchGatewayStablePools(130, { minTvlUsd: 1_000 });
    // dailyFees = 10e6 * 100/1e6 = 1000; 1000 / 1e6 * 365 * 100 = 36.5%
    expect(p.aprPct).toBeCloseTo(36.5, 6);
  });

  it("stamps every row with the time the answer arrived", async () => {
    vi.stubGlobal("fetch", answer(LIST));
    const before = Date.now();
    const [p] = await fetchGatewayStablePools(130);
    expect(p.dataAt).toBeGreaterThanOrEqual(before);
    expect(p.dataAt).toBeLessThanOrEqual(Date.now());
    expect(p.aprStale).toBeUndefined();
  });

  it("returns [] for a chain the gateway does not serve", async () => {
    vi.stubGlobal("fetch", vi.fn());
    expect(await fetchGatewayStablePools(1301)).toEqual([]);
    expect((globalThis.fetch as ReturnType<typeof vi.fn>).mock?.calls?.length ?? 0).toBe(0);
  });

  it("throws the service's status — a retired API reads as 410, not as 'no pools'", async () => {
    vi.stubGlobal("fetch", answer({ code: "GONE" }, 410));
    await expect(fetchGatewayStablePools(130)).rejects.toThrow("uniswap data api 410");
  });
});

describe("fetchGatewayPools paging", () => {
  it("follows nextPageToken and stops when the service has no more", async () => {
    const fn = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(page([row("0x" + "55".repeat(32))], "tok-2")), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(page([row(USDC_USDT0_ID)])), { status: 200 }));
    vi.stubGlobal("fetch", fn);
    const pools = await fetchGatewayPools(130, { stableOnly: false });
    expect(pools.map((p) => p.poolId)).toEqual([USDC_USDT0_ID]);
    expect(bodies(fn).map((b) => b.page)).toEqual([{ pageSize: 100 }, { pageSize: 100, pageToken: "tok-2" }]);
  });

  it("fails the whole answer when a later page fails — half a list would drop pools silently", async () => {
    const fn = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(page([row(USDC_USDT0_ID)], "tok-2")), { status: 200 }))
      .mockResolvedValueOnce(new Response("{}", { status: 503 }));
    vi.stubGlobal("fetch", fn);
    await expect(fetchGatewayPools(130, { stableOnly: false })).rejects.toThrow("uniswap data api 503");
  });
});

// Real ExploreStats rows captured 2026-07-28 (the brute-force recovery is still the fallback, task_222). `gatewayFee` is what the endpoint reported; the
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
// fetchGatewayPoolAprs — the by-poolId lookup behind the position card's APR (task_056). The
// discovery reader with every discovery filter removed: a manager's pool has to be findable here
// whatever it trades and however small it is.
// ---------------------------------------------------------------------------------------------

describe("fetchGatewayPoolAprs", () => {
  const ETH_USDC_ARB = "0x864abca0a6202dba5b8868772308da953ff125b0f95015adbf89aaf579e903a8";
  const TINY_ID = "0x" + "22".repeat(32);
  const HOOKED_ID = "0x" + "77".repeat(32);
  const aprList = page([
    row(ETH_USDC_ARB.toUpperCase().replace("0X", "0x"), { token0: tok(ZERO, "ETH", 18), feeTier: 500, tickSpacing: 10, effectiveFee: 625 }, { tvl: 4_000_000, volume1d: 200_000_000, apr: 22.7 }),
    // Dust and non-stable — still answers, the caller already holds a position in it.
    row(TINY_ID, { token0: tok("0x00000000000000000000000000000000000000aa", "FOO", 18), feeTier: 3000 }, { tvl: 40, volume1d: 4 }),
    row(HOOKED_ID, { hookAddress: "0x1234000000000000000000000000000000000000" }, { tvl: 1_000, apr: 5 }),
    row("0x1111111111111111111111111111111111111111", {}, { tvl: 9_000_000 }), // 20-byte id: never answers for a poolId
  ]);

  it("keys V4 pools by lowercase poolId with the service's APR and TVL", async () => {
    vi.stubGlobal("fetch", answer(aprList));
    const map = await fetchGatewayPoolAprs(42161, 1_000);
    expect(map[ETH_USDC_ARB]).toEqual({
      tvlUsd: 4_000_000,
      aprPct: 22.7,
      currency0: ZERO,
      currency1: USDT0,
      symbol0: "ETH",
      symbol1: "USDT0",
      fee: 500,
      hooks: undefined,
      dataAt: 1_000,
    });
  });

  it("keeps pools every discovery filter would have dropped — dust, non-stable, hooked", async () => {
    vi.stubGlobal("fetch", answer(aprList));
    const map = await fetchGatewayPoolAprs(42161);
    expect(map).toHaveProperty(TINY_ID);
    expect(map[HOOKED_ID]?.hooks).toBe("0x1234000000000000000000000000000000000000");
    // The hooked rows are wanted here: the ask carries no hooks filter.
    expect(bodies(globalThis.fetch as ReturnType<typeof vi.fn>)[0].filter).toEqual({ protocolVersions: ["PROTOCOL_VERSION_V4"] });
  });

  it("never answers for a non-V4 id", async () => {
    vi.stubGlobal("fetch", answer(aprList));
    const map = await fetchGatewayPoolAprs(42161);
    expect(map["0x1111111111111111111111111111111111111111"]).toBeUndefined();
    expect(Object.keys(map)).toHaveLength(3);
  });

  it("returns {} without a request for a chain the gateway does not serve", async () => {
    vi.stubGlobal("fetch", vi.fn());
    expect(await fetchGatewayPoolAprs(1301)).toEqual({});
    expect((globalThis.fetch as ReturnType<typeof vi.fn>).mock?.calls?.length ?? 0).toBe(0);
  });

  it("throws on an upstream error rather than reporting no APR anywhere", async () => {
    vi.stubGlobal("fetch", answer("nope", 503));
    await expect(fetchGatewayPoolAprs(42161)).rejects.toThrow(/uniswap data api 503/);
  });
});

// task_189 → task_222: the per-pool record behind the pool page. data.v2 has no daily series, token
// balances, tx count or creation time — those come back empty and the page leaves their fields out.
describe("fetchGatewayPool", () => {
  const ETH_USDC_ID = "0x864abca0a6202dba5b8868772308da953ff125b0f95015adbf89aaf579e903a8";
  const ARB_USDC = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831";
  const record = (over: Partial<Row["pool"]> = {}) =>
    page([
      row(ETH_USDC_ID, { chainId: 42161, token0: tok(ZERO, "ETH", 18), token1: tok(ARB_USDC, "USDC"), feeTier: 500, tickSpacing: 10, effectiveFee: 625, ...over }, { tvl: 6_969_894.74, volume1d: 2_461_551.22, apr: 23.08 }),
    ]);
  const stub = (body: unknown, status = 200) => {
    const fn = answer(body, status);
    vi.stubGlobal("fetch", fn);
    return fn;
  };

  it("finds the pool by poolId and verifies its reported key", async () => {
    const fn = stub(record());
    const p = await fetchGatewayPool(42161, ETH_USDC_ID.toUpperCase().replace("0X", "0x"));
    expect(p).toEqual({
      poolId: ETH_USDC_ID,
      currency0: ZERO,
      currency1: ARB_USDC,
      symbol0: "ETH",
      symbol1: "USDC",
      decimals0: 18,
      decimals1: 6,
      feeTier: 625, // what a swap pays
      fee: 500, // the PoolKey fee, verified against the poolId
      tickSpacing: 10,
      hooks: ZERO,
      tvlUsd: 6_969_894.74,
      volume24hUsd: 2_461_551.22,
      aprPct: 23.08,
      days: [],
      dataAt: expect.any(Number), // when the answer arrived — the read side judges it (withholdStaleFacts)
    });
    expect(bodies(fn)[0]).toEqual({
      chainIds: [42161],
      sort: { orderBy: "POOLS_ORDER_BY_TVL" },
      filter: { protocolVersions: ["PROTOCOL_VERSION_V4"], searchQuery: ETH_USDC_ID, includeSpam: true },
      page: { pageSize: 5 },
    });
  });

  it("answers null when the search finds no pool with exactly this id", async () => {
    stub(page([row("0x" + "99".repeat(32))]));
    expect(await fetchGatewayPool(42161, ETH_USDC_ID)).toBeNull();
    stub(page([]));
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
    await expect(fetchGatewayPool(42161, ETH_USDC_ID)).rejects.toThrow("uniswap data api 503");
  });

  it("leaves the fee out when no key reproduces the poolId, rather than print the reported one", async () => {
    const id = "0x" + "12".repeat(32);
    stub(page([row(id, { chainId: 42161, token0: tok(ZERO, "ETH", 18), token1: tok(ARB_USDC, "USDC"), feeTier: 500, tickSpacing: 10 })]));
    const p = await fetchGatewayPool(42161, id);
    expect(p?.fee).toBeUndefined();
    expect(p?.tickSpacing).toBe(10);
  });

  it("keeps a hooked pool's hook and verifies nothing it cannot", async () => {
    const id = "0x" + "13".repeat(32);
    stub(page([row(id, { hookAddress: "0x1234000000000000000000000000000000000000" })]));
    const p = await fetchGatewayPool(130, id);
    expect(p?.hooks).toBe("0x1234000000000000000000000000000000000000");
    expect(p?.fee).toBeUndefined();
  });
});
