import { describe, expect, it } from "vitest";
import { zeroAddress } from "viem";
import { GAS_TTL_MS, PRICES_TTL_MS, makePrices } from "./prices.js";

const WETH_ARB = "0x82af49447d8a07e3bd95bd0d56f35241523fbab1";
const USDC = "0xaf88d065e77c8cc2239327c5edb3a432268e5831";

function setup(opts: { prices?: () => Promise<Record<string, number>>; gas?: () => Promise<bigint>; noClient?: boolean } = {}) {
  let t = 1_000_000;
  const calls = { prices: 0, gas: 0 };
  const getPrices = makePrices({
    now: () => t,
    fetchPrices: async () => {
      calls.prices += 1;
      return { prices: await (opts.prices ?? (async () => ({ [WETH_ARB.toUpperCase().replace("0X", "0x")]: 4000, [USDC]: 1 })))(), source: "gateway" };
    },
    clientFor: () =>
      opts.noClient
        ? undefined
        : {
            getGasPrice: async () => {
              calls.gas += 1;
              return (opts.gas ?? (async () => 10_000_000n))(); // 0.01 gwei
            },
          },
  });
  return { getPrices, calls, advance: (ms: number) => (t += ms) };
}

describe("insight get_prices", () => {
  it("prices the native token as WETH and gas per operation in USD", async () => {
    const { getPrices } = setup();
    const a = await getPrices(42161);
    expect(a.prices[WETH_ARB]).toBe(4000);
    expect(a.prices[zeroAddress]).toBe(4000);
    expect(a.native).toEqual({ usd: 4000 });
    expect(a.gas?.gwei).toBeCloseTo(0.01);
    // 0.01 gwei × 500k × $4000 = $0.02
    expect(a.gas?.opsUsd?.recenter).toBeCloseTo(0.02);
    expect(a.stale).toBeUndefined();
  });

  it("filters to the asked tokens and names the unpriced ones", async () => {
    const { getPrices } = setup();
    const a = await getPrices(42161, [USDC.toUpperCase().replace("0X", "0x"), "0x0000000000000000000000000000000000000001"]);
    expect(Object.keys(a.prices)).toEqual([USDC]);
    expect(a.unpriced).toEqual(["0x0000000000000000000000000000000000000001"]);
  });

  it("passes on which stablecoins were derived, narrowed to the asked tokens (task_196)", async () => {
    const getPrices = makePrices({
      now: () => 1,
      fetchPrices: async () => ({ prices: { [USDC]: 1, [WETH_ARB]: 4000 }, source: "gateway", derived: [USDC.toUpperCase().replace("0X", "0x")] }),
      clientFor: () => undefined,
    });
    expect((await getPrices(42161)).derived).toEqual([USDC]);
    expect((await getPrices(42161, [WETH_ARB])).derived).toBeUndefined();
  });

  it("caches prices five minutes and gas thirty seconds", async () => {
    const { getPrices, calls, advance } = setup();
    await getPrices(42161);
    advance(GAS_TTL_MS - 1);
    await getPrices(42161);
    expect(calls).toEqual({ prices: 1, gas: 1 });
    advance(2);
    await getPrices(42161);
    expect(calls).toEqual({ prices: 1, gas: 2 });
    advance(PRICES_TTL_MS);
    await getPrices(42161);
    expect(calls.prices).toBe(2);
  });

  it("serves the last good copy marked stale when a refresh fails", async () => {
    let fail = false;
    const { getPrices, advance } = setup({
      prices: async () => {
        if (fail) throw new Error("explore gateway 502");
        return { [USDC]: 1 };
      },
    });
    await getPrices(42161);
    fail = true;
    advance(PRICES_TTL_MS + 1);
    const a = await getPrices(42161);
    expect(a.prices[USDC]).toBe(1);
    expect(a.stale).toBe(true);
    expect(a.degraded?.[0]).toMatch(/502/);
  });

  it("degrades instead of failing with no prices and no RPC", async () => {
    const { getPrices } = setup({
      noClient: true,
      prices: async () => {
        throw new Error("down");
      },
    });
    const a = await getPrices(1);
    expect(a.prices).toEqual({});
    expect(a.gas).toBeUndefined();
    expect(a.degraded).toHaveLength(2);
  });

  it("gives gas in gwei but no USD when the native token is unpriced", async () => {
    const { getPrices } = setup({ prices: async () => ({ [USDC]: 1 }) });
    const a = await getPrices(42161);
    expect(a.gas?.gwei).toBeCloseTo(0.01);
    expect(a.gas?.opsUsd).toBeUndefined();
  });
});

// task_219: a gateway that answers 200 with the same old snapshot is frozen, not failing.
describe("insight get_prices: gateway freshness", () => {
  const FROZEN_AT = Date.parse("2026-10-20T09:11:37Z");
  const NOW = FROZEN_AT + 286.2 * 3_600_000;
  const withSnapshot = (dataAt: number | undefined, now = NOW) => {
    let t = now;
    const getPrices = makePrices({
      now: () => t,
      fetchPrices: async () => ({ prices: { [USDC]: 1, [WETH_ARB]: 4000 }, source: "gateway", ...(dataAt !== undefined ? { dataAt } : {}) }),
      clientFor: () => undefined,
    });
    return { getPrices, advance: (ms: number) => (t += ms) };
  };

  it("marks a frozen snapshot gatewayStale with its clock, still serving the prices", async () => {
    const a = await withSnapshot(FROZEN_AT).getPrices(42161);
    expect(a.gatewayStale).toBe(true);
    expect(a.gatewayDataAt).toBe("2026-10-20T09:11:37.000Z");
    expect(a.prices[USDC]).toBe(1);
    // `stale` keeps its own meaning: no refresh failed.
    expect(a.stale).toBeUndefined();
  });

  it("does not mark a fresh snapshot", async () => {
    const a = await withSnapshot(NOW - 20 * 60_000).getPrices(42161);
    expect(a.gatewayStale).toBe(false);
    expect(a.gatewayDataAt).toBe(new Date(NOW - 20 * 60_000).toISOString());
  });

  it("judges a cached copy at answer time", async () => {
    const { getPrices, advance } = withSnapshot(NOW - 2 * 3_600_000 - 59 * 60_000);
    expect((await getPrices(42161)).gatewayStale).toBe(false);
    advance(2 * 60_000);
    expect((await getPrices(42161)).gatewayStale).toBe(true);
  });

  it("says nothing about freshness when the answer has no clock", async () => {
    const a = await withSnapshot(undefined).getPrices(42161);
    expect(a.gatewayStale).toBeUndefined();
    expect(a.gatewayDataAt).toBeUndefined();
  });
});
