import { describe, it, expect } from "vitest";
import { parseTokenList } from "./tokenList";

const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F";

describe("parseTokenList", () => {
  const raw = [
    { chainId: 1, address: USDC, symbol: "USDC", name: "USD Coin", decimals: 6 },
    { chainId: 1, address: DAI, symbol: "DAI", name: "Dai", decimals: 18 },
    { chainId: 8453, address: USDC, symbol: "USDC", name: "USD Coin", decimals: 6 }, // other chain
    { chainId: 1, address: USDC.toLowerCase(), symbol: "USDC2", name: "dup", decimals: 6 }, // dupe addr
    { chainId: 1, symbol: "NOADDR", name: "x", decimals: 18 }, // no address
    { chainId: 1, address: "0xnothex", symbol: "BAD", name: "x", decimals: 18 }, // invalid address
    { chainId: 1, address: DAI, symbol: "NODEC", name: "x" }, // missing decimals (also dupe of DAI)
  ];

  it("filters by chainId, dedupes by address, drops malformed, sorts by symbol", () => {
    const out = parseTokenList(raw as never, 1);
    expect(out.map((t) => t.symbol)).toEqual(["DAI", "USDC"]); // sorted; dupes/other-chain/malformed dropped
    expect(out[1].decimals).toBe(6);
    expect(out[0].address).toBe(DAI); // checksummed
  });

  it("returns [] for a chain with no tokens", () => {
    expect(parseTokenList(raw as never, 999)).toEqual([]);
  });
});
