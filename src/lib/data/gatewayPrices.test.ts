import { afterEach, describe, expect, it, vi } from "vitest";
import { EmptyPrices, fetchGatewayTokenPrices, fetchGatewayTokenPricesStrict } from "./gatewayPrices";

function mockFetch(payload: unknown, ok = true, status = 200) {
  const fn = vi.fn(async () => ({ ok, status, json: async () => payload }) as unknown as Response);
  vi.stubGlobal("fetch", fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

describe("fetchGatewayTokenPrices", () => {
  it("folds per-token prices out of the pool rows, first occurrence wins, junk skipped", async () => {
    mockFetch({
      stats: {
        poolStats: [
          { token0: { address: "0xAAA", price: { value: 2 } }, token1: { address: "0xBBB", price: { value: 0 } } },
          { token0: { address: "0xaaa", price: { value: 3 } }, token1: { address: "", price: { value: 1 } } },
          { token0: { address: "0xccc", price: { value: Number.NaN } }, token1: { address: "0xddd" } },
        ],
      },
    });
    expect(await fetchGatewayTokenPrices(8453)).toEqual({ "0xaaa": 2 });
  });

  // task_196: the gateway returned USDS with price null in both its pools (Ethereum, 2026-10-23).
  it("prices a known stablecoin the gateway left out from the stablecoin it is pooled with, and nothing else", async () => {
    const USDT = "0xdac17f958d2ee523a2206206994597c13d831ec7";
    const USDS = "0xdc035d45d973e3ec169d2276ddab16f1e407384f";
    const WETH = "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2";
    const XYZ = "0x00000000000000000000000000000000000000ff";
    mockFetch({
      stats: {
        poolStats: [
          { token0: { address: USDT, price: { value: 1.0002 } }, token1: { address: USDS, price: null } },
          { token0: { address: WETH, price: { value: 2300 } }, token1: { address: XYZ, price: null } },
        ],
      },
    });
    expect(await fetchGatewayTokenPricesStrict(1)).toEqual({ prices: { [USDT]: 1.0002, [USDS]: 1.0002, [WETH]: 2300 }, source: "gateway", derived: [USDS] });
  });

  it("does not price a stablecoin from a volatile partner", async () => {
    const USDS = "0xdc035d45d973e3ec169d2276ddab16f1e407384f";
    const WETH = "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2";
    mockFetch({ stats: { poolStats: [{ token0: { address: WETH, price: { value: 2300 } }, token1: { address: USDS } }] } });
    expect(await fetchGatewayTokenPricesStrict(1)).toEqual({ prices: { [WETH]: 2300 }, source: "gateway" });
  });

  it("returns {} for a chain without a gateway, without fetching", async () => {
    const fn = mockFetch({});
    expect(await fetchGatewayTokenPrices(1301)).toEqual({});
    expect(fn).not.toHaveBeenCalled();
  });

  it("throws on an HTTP error", async () => {
    mockFetch({}, false, 503);
    await expect(fetchGatewayTokenPrices(8453)).rejects.toThrow("explore gateway 503");
  });
});

// task_078: a 200 with an empty poolStats used to be a cacheable success that valued every volatile
// token on the chain at nothing for an hour.
describe("fetchGatewayTokenPricesStrict", () => {
  it("refuses to hand an empty map from a gateway chain to the cache", async () => {
    mockFetch({ stats: { poolStats: [] } });
    await expect(fetchGatewayTokenPricesStrict(8453)).rejects.toBeInstanceOf(EmptyPrices);
  });

  it("tells a chain without a gateway apart from a gateway that priced nothing", async () => {
    mockFetch({});
    expect(await fetchGatewayTokenPricesStrict(1301)).toEqual({ prices: {}, source: "none" });
  });

  it("passes a populated map through with its source", async () => {
    mockFetch({ stats: { poolStats: [{ token0: { address: "0xaaa", price: { value: 2 } }, token1: { address: "0xbbb", price: { value: 1 } } }] } });
    expect(await fetchGatewayTokenPricesStrict(8453)).toEqual({ prices: { "0xaaa": 2, "0xbbb": 1 }, source: "gateway" });
  });
});
