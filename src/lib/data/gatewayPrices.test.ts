import { afterEach, describe, expect, it, vi } from "vitest";
import { EmptyPrices, fetchGatewayTokenPrices, fetchGatewayTokenPricesStrict, gatewayPriceMap } from "./gatewayPrices";

// task_222: prices come from the Uniswap data API in two steps — ListPools names the chain's tokens
// (it carries no prices), GetTokens prices them (`price.spotUsd`). The stub answers each method from
// its own fixture and records what was asked.
type Tok = { address: string; price?: { spotUsd?: number } | null };
const pool = (a0: string, a1: string) => ({
  pool: { poolId: "0x" + "ab".repeat(32), protocolVersion: "PROTOCOL_VERSION_V4", token0: { address: a0 }, token1: { address: a1 } },
  stats: { tvl: 1 },
});
function stub(pools: ReturnType<typeof pool>[], tokens: Tok[], status = 200) {
  const asked: { method: string; body: { tokens?: { address: string }[] } }[] = [];
  const fn = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const method = String(url).split("/").pop() as string;
    asked.push({ method, body: JSON.parse(String(init?.body)) });
    if (status !== 200) return new Response("{}", { status });
    return new Response(JSON.stringify(method === "ListPools" ? { pools, page: {} } : { tokens }), { status: 200 });
  });
  vi.stubGlobal("fetch", fn);
  return { fn, asked };
}

afterEach(() => vi.unstubAllGlobals());

describe("fetchGatewayTokenPrices", () => {
  it("prices the pools' tokens by GetTokens spotUsd, lowercased; unpriced and junk prices skipped", async () => {
    const { asked } = stub(
      [pool("0xAAA", "0xBBB"), pool("0xaaa", "0xCCC")],
      [
        { address: "0xAAA", price: { spotUsd: 2 } },
        { address: "0xBBB", price: { spotUsd: 0 } },
        { address: "0xCCC", price: { spotUsd: Number.NaN } },
        { address: "0xDDD", price: null },
      ],
    );
    expect(await fetchGatewayTokenPrices(8453)).toEqual({ "0xaaa": 2 });
    // One ListPools, then one GetTokens naming every pool token once (plus the chain's stablecoins).
    expect(asked.map((a) => a.method)).toEqual(["ListPools", "GetTokens"]);
    const named = asked[1].body.tokens!.map((t) => t.address);
    expect(named).toEqual(expect.arrayContaining(["0xaaa", "0xbbb", "0xccc"]));
    expect(new Set(named).size).toBe(named.length);
  });

  // task_196: the gateway left USDS unpriced in both its pools (Ethereum, 2026-10-23).
  it("prices a known stablecoin the gateway left out from the stablecoin it is pooled with, and nothing else", async () => {
    const USDT = "0xdac17f958d2ee523a2206206994597c13d831ec7";
    const USDS = "0xdc035d45d973e3ec169d2276ddab16f1e407384f";
    const WETH = "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2";
    const XYZ = "0x00000000000000000000000000000000000000ff";
    stub([pool(USDT, USDS), pool(WETH, XYZ)], [
      { address: USDT, price: { spotUsd: 1.0002 } },
      { address: WETH, price: { spotUsd: 2300 } },
    ]);
    const out = await fetchGatewayTokenPricesStrict(1);
    expect(out).toMatchObject({ prices: { [USDT]: 1.0002, [USDS]: 1.0002, [WETH]: 2300 }, source: "gateway", derived: [USDS] });
    expect(out.prices[XYZ]).toBeUndefined();
  });

  it("does not price a stablecoin from a volatile partner", async () => {
    const USDS = "0xdc035d45d973e3ec169d2276ddab16f1e407384f";
    const WETH = "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2";
    stub([pool(WETH, USDS)], [{ address: WETH, price: { spotUsd: 2300 } }]);
    const out = await fetchGatewayTokenPricesStrict(1);
    expect(out.prices).toEqual({ [WETH]: 2300 });
    expect(out.derived).toBeUndefined();
  });

  it("returns {} for a chain without a gateway, without fetching", async () => {
    const { fn } = stub([], []);
    expect(await fetchGatewayTokenPrices(1301)).toEqual({});
    expect(fn).not.toHaveBeenCalled();
  });

  it("throws on an HTTP error", async () => {
    stub([], [], 503);
    await expect(fetchGatewayTokenPrices(8453)).rejects.toThrow("uniswap data api 503");
  });
});

// task_078: a 200 that priced nothing must not become a cacheable success that values every volatile
// token on the chain at nothing for an hour.
describe("fetchGatewayTokenPricesStrict", () => {
  it("refuses to hand an empty map from a gateway chain to the cache", async () => {
    stub([], []);
    await expect(fetchGatewayTokenPricesStrict(8453)).rejects.toBeInstanceOf(EmptyPrices);
  });

  it("tells a chain without a gateway apart from a gateway that priced nothing", async () => {
    stub([], []);
    expect(await fetchGatewayTokenPricesStrict(1301)).toEqual({ prices: {}, source: "none" });
  });

  it("passes a populated map through with its source and the time it arrived", async () => {
    stub([pool("0xaaa", "0xbbb")], [
      { address: "0xaaa", price: { spotUsd: 2 } },
      { address: "0xbbb", price: { spotUsd: 1 } },
    ]);
    const before = Date.now();
    const out = await fetchGatewayTokenPricesStrict(8453);
    expect(out).toMatchObject({ prices: { "0xaaa": 2, "0xbbb": 1 }, source: "gateway" });
    expect(out.dataAt).toBeGreaterThanOrEqual(before);
  });
});

describe("gatewayPriceMap", () => {
  it("stamps the map with the clock it is given — data.v2 carries none of its own", async () => {
    stub([pool("0xaaa", "0xbbb")], [{ address: "0xaaa", price: { spotUsd: 2 } }]);
    expect((await gatewayPriceMap(8453, () => 1_234)).dataAt).toBe(1_234);
  });

  it("asks GetTokens in batches of 100", async () => {
    const pools = Array.from({ length: 120 }, (_, i) => pool(`0x${(i * 2).toString(16).padStart(40, "0")}`, `0x${(i * 2 + 1).toString(16).padStart(40, "0")}`));
    const { asked } = stub(pools, [{ address: pools[0].pool.token0.address, price: { spotUsd: 1 } }]);
    await gatewayPriceMap(8453);
    const batches = asked.filter((a) => a.method === "GetTokens").map((a) => a.body.tokens!.length);
    expect(batches.length).toBeGreaterThanOrEqual(3);
    expect(Math.max(...batches)).toBe(100);
  });
});
