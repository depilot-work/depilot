import { describe, expect, it } from "vitest";
import { byChain, chainsOf, DEFAULT_FILTERS, DUST_USD, isDust, parseFilters } from "./managerFilter";

const rows = [
  { chainId: 42161, manager: "0xa" },
  { chainId: 1, manager: "0xb" },
  { chainId: 42161, manager: "0xc" },
];

describe("chainsOf", () => {
  it("lists the chains present, in supported-chain order, once each", () => {
    expect(chainsOf(rows)).toEqual([1, 42161]);
  });

  it("is empty for an empty list", () => {
    expect(chainsOf([])).toEqual([]);
  });
});

describe("byChain", () => {
  it("keeps every row for 'all'", () => {
    expect(byChain(rows, null)).toEqual(rows);
  });

  it("keeps only the chosen chain", () => {
    expect(byChain(rows, 42161).map((r) => r.manager)).toEqual(["0xa", "0xc"]);
  });

  it("ignores a chosen chain that is not in the data instead of showing an empty grid", () => {
    expect(byChain(rows, 8453)).toEqual(rows);
  });
});

describe("isDust", () => {
  it("hides a loaded, fully priced manager below the threshold", () => {
    expect(isDust({ tvl: 6.99, unpriced: [], loaded: true })).toBe(true);
    expect(isDust({ tvl: DUST_USD, unpriced: [], loaded: true })).toBe(false);
  });

  it("never hides while the value is still loading — tvl is 0 until then", () => {
    expect(isDust({ tvl: 0, unpriced: [], loaded: false })).toBe(false);
  });

  it("never hides a lower bound — an unpriced token could be worth anything", () => {
    expect(isDust({ tvl: 0, unpriced: ["0xtoken"], loaded: true })).toBe(false);
  });

  it("takes a custom threshold", () => {
    expect(isDust({ tvl: 50, unpriced: [], loaded: true }, 100)).toBe(true);
  });
});

describe("parseFilters", () => {
  it("returns the defaults for nothing, garbage and the wrong shape", () => {
    expect(parseFilters(null)).toEqual(DEFAULT_FILTERS);
    expect(parseFilters("{not json")).toEqual(DEFAULT_FILTERS);
    expect(parseFilters("42")).toEqual(DEFAULT_FILTERS);
    expect(parseFilters('{"chainId":"1","hideDust":"yes"}')).toEqual(DEFAULT_FILTERS);
  });

  it("round-trips a valid value", () => {
    const f = { chainId: 130, hideDust: true };
    expect(parseFilters(JSON.stringify(f))).toEqual(f);
  });
});
