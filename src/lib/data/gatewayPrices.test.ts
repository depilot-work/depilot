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
