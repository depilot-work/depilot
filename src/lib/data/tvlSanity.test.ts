import { describe, expect, it } from "vitest";
import { priceOf, pricedTvlUsd } from "./tvlSanity";

const WETH = "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2";
const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"; // on the Ethereum stable allowlist
const LINK = "0x514910771af9ca656af840dff83e8264ecf986ca";
const NATIVE = "0x0000000000000000000000000000000000000000";

describe("priceOf — the rule positions are valued by", () => {
  it("prices native ETH by the chain's WETH", () => {
    expect(priceOf(1, { [WETH]: 4000 }, NATIVE)).toBe(4000);
  });
  it("matches the map case-insensitively", () => {
    expect(priceOf(1, { [LINK]: 15 }, LINK.toUpperCase().replace("0X", "0x"))).toBe(15);
  });
  it("values an allowlisted stable the gateway missed at $1, and nothing else", () => {
    expect(priceOf(1, {}, USDC)).toBe(1);
    expect(priceOf(1, {}, LINK)).toBeUndefined();
    expect(priceOf(1, {}, NATIVE)).toBeUndefined();
  });
  it("ignores a non-positive price", () => {
    expect(priceOf(1, { [LINK]: 0 }, LINK)).toBeUndefined();
  });
});

describe("pricedTvlUsd", () => {
  const base = { chainId: 1, prices: { [WETH]: 4000, [LINK]: 15 }, currency0: NATIVE, currency1: LINK };
  it("sums both legs", () => {
    expect(pricedTvlUsd({ ...base, amount0: 2, amount1: 100 })).toEqual({ tvlUsd: 9500 });
  });
  it("calls a negative or unreadable amount `negative`, before looking at prices", () => {
    expect(pricedTvlUsd({ ...base, amount0: -5630, amount1: 1 })).toEqual({ reason: "negative" });
    expect(pricedTvlUsd({ ...base, amount0: NaN, amount1: 1 })).toEqual({ reason: "negative" });
    expect(pricedTvlUsd({ ...base, prices: {}, amount0: -1, amount1: 1 })).toEqual({ reason: "negative" });
  });
  it("calls a leg without a price `unpriced`, not $0", () => {
    expect(pricedTvlUsd({ ...base, prices: { [WETH]: 4000 }, amount0: 1, amount1: 0 })).toEqual({ reason: "unpriced" });
  });
});
