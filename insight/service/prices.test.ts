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
