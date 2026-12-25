import { describe, expect, it, vi } from "vitest";
import type { Address, Hex } from "viem";
import type { PoolCandidate } from "@/lib/data/pools";
import { GATEWAY_STALE_MS } from "@/lib/data/gatewayPrices";
import { TOP_POOLS_MIN_TVL_USD, makeTopPools, matchesPair, type TopPoolsSnapshot } from "./topPools.js";

const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as Address;
const USDT = "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2" as Address;
const WETH = "0x4200000000000000000000000000000000000006" as Address;
const ZERO = "0x0000000000000000000000000000000000000000" as Address;

const id = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;
function pool(n: number, c0: Address, s0: string, c1: Address, s1: string, tvlUsd: number | undefined, aprPct: number | undefined): PoolCandidate {
  return { poolId: id(n), currency0: c0, currency1: c1, fee: 100, tickSpacing: 1, hooks: ZERO, symbol0: s0, symbol1: s1, tvlUsd, aprPct, source: "gateway" };
}

const NOW = Date.UTC(2026, 11, 25, 10);
const stable = [
  pool(1, USDC, "USDC", USDT, "USDT", 2_000_000, 4),
  pool(2, USDC, "USDC", USDT, "USDT", 500_000, 9),
  pool(3, USDC, "USDC", USDT, "USDT", 50, 900), // dust: below the TVL floor
  pool(4, USDC, "USDC", USDT, "USDT", 900_000, undefined), // no APR
];
const volatile = [pool(10, ZERO, "ETH", USDC, "USDC", 5_000_000, 20), pool(11, USDC, "USDC", WETH, "WETH", 3_000_000, 30)];
const snap = (dataAt = NOW): TopPoolsSnapshot => ({ stable, all: [...stable, ...volatile], dataAt });

describe("top_pools (task_307)", () => {
  it.each([1, 130, 8453, 42161])("answers without a manager on chain %i", async (chainId) => {
    const source = vi.fn(async () => snap());
    const r = await makeTopPools({ source, now: () => NOW })({ chainId, kind: "stable" });
    expect(source).toHaveBeenCalledWith(chainId);
    expect(r.pools.map((p) => p.poolId)).toEqual([id(2), id(1)]); // by APR, dust and APR-less left out
    expect(r.minTvlUsd).toBe(TOP_POOLS_MIN_TVL_USD);
    expect(r.dataAt).toBe(new Date(NOW).toISOString());
    expect(r.stale).toBe(false);
    expect(r.pools[0]).toMatchObject({ key: { currency0: USDC, currency1: USDT, fee: 100, tickSpacing: 1, hooks: ZERO }, tvlUsd: 500_000, aprPct: 9, source: "gateway" });
    expect(r.caveats.join(" ")).toMatch(/not a forecast/);
    expect(r.caveats.join(" ")).toMatch(/price feed/);
    expect(r.next.map((n) => n.tool)).toEqual(["list_strategies", "quote_create_manager", "prepare_create_manager"]);
  });

  it("refuses a chain it does not serve, with the reason", async () => {
    const source = vi.fn(async () => snap());
    const r = await makeTopPools({ source })({ chainId: 10, kind: "stable" });
    expect(r.pools).toEqual([]);
    expect(r.reason).toMatch(/not served/);
    expect(source).not.toHaveBeenCalled();
  });

  it("keeps stable and volatile apart", async () => {
    const tp = makeTopPools({ source: async () => snap(), now: () => NOW });
    const s = await tp({ chainId: 8453, kind: "stable" });
    const v = await tp({ chainId: 8453, kind: "volatile" });
    expect(v.pools.map((p) => p.poolId)).toEqual([id(11), id(10)]);
    const sIds = new Set(s.pools.map((p) => p.poolId));
    expect(v.pools.some((p) => sIds.has(p.poolId))).toBe(false);
  });

  it("matches a pair in either order, by symbol or address", async () => {
    const tp = makeTopPools({ source: async () => snap(), now: () => NOW });
    const a = await tp({ chainId: 8453, kind: "volatile", pair: ["weth", "USDC"] });
    const b = await tp({ chainId: 8453, kind: "volatile", pair: [USDC.toLowerCase(), WETH] });
    expect(a.pools.map((p) => p.poolId)).toEqual([id(11)]);
    expect(b.pools).toEqual(a.pools);
    expect(matchesPair(volatile[0], ["USDC", "ETH"])).toBe(true);
    expect(matchesPair(volatile[0], ["USDC", ""])).toBe(false);
  });

  it("caps the limit at 50 and defaults to 10", async () => {
    const many = Array.from({ length: 60 }, (_, i) => pool(100 + i, USDC, "USDC", USDT, "USDT", 1e6, i));
    const tp = makeTopPools({ source: async () => ({ stable: many, all: many, dataAt: NOW }), now: () => NOW });
    expect((await tp({ chainId: 1, kind: "stable" })).pools).toHaveLength(10);
    const r = await tp({ chainId: 1, kind: "stable", limit: 500 });
    expect(r.limit).toBe(50);
    expect(r.pools).toHaveLength(50);
    expect(r.pools[0].aprPct).toBe(59);
  });

  it("explains an empty answer", async () => {
    const tp = makeTopPools({ source: async () => snap(), now: () => NOW });
    const r = await tp({ chainId: 8453, kind: "stable", pair: ["DAI", "USDC"] });
    expect(r.pools).toEqual([]);
    expect(r.reason).toMatch(/no stable pools trading DAI\/USDC/);
    const none = await makeTopPools({ source: async () => ({ stable: [], all: [], dataAt: NOW }), now: () => NOW })({ chainId: 130, kind: "volatile" });
    expect(none.reason).toMatch(/lists no hookless volatile pools/);
  });

  it("explains a source that fails or hangs", async () => {
    const failed = await makeTopPools({ source: async () => Promise.reject(new Error("data api 503")) })({ chainId: 8453, kind: "stable" });
    expect(failed.pools).toEqual([]);
    expect(failed.reason).toMatch(/did not answer: data api 503/);
    vi.useFakeTimers();
    try {
      const hung = makeTopPools({ source: () => new Promise(() => {}), timeoutMs: 5_000 })({ chainId: 8453, kind: "stable" });
      await vi.advanceTimersByTimeAsync(5_000);
      const r = await hung;
      expect(r.reason).toMatch(/timed out after 5000 ms/);
    } finally {
      vi.useRealTimers();
    }
  });

  it("caches per chain, and marks a copy served after a failed refresh", async () => {
    let t = NOW;
    let fail = false;
    const source = vi.fn(async () => {
      if (fail) throw new Error("data api 503");
      return snap(t);
    });
    const tp = makeTopPools({ source, now: () => t, cacheMs: 60_000 });
    await tp({ chainId: 8453, kind: "stable" });
    await tp({ chainId: 8453, kind: "volatile" });
    expect(source).toHaveBeenCalledTimes(1);

    t = NOW + 120_000;
    fail = true;
    const r = await tp({ chainId: 8453, kind: "stable" });
    expect(source).toHaveBeenCalledTimes(2);
    expect(r.stale).toBe(true);
    expect(r.pools.length).toBe(2);
    expect(r.dataAt).toBe(new Date(NOW).toISOString());
    expect(r.reason).toMatch(/refresh failed: data api 503/);

    t = NOW + GATEWAY_STALE_MS + 1;
    const old = await tp({ chainId: 8453, kind: "stable" });
    expect(old.stale).toBe(true);
    expect(old.pools).toEqual([]);
    expect(old.reason).toMatch(/older than 3 hours/);
  });

  it("fills the cache from a refresh that outlived the wait", async () => {
    let resolve!: (s: TopPoolsSnapshot) => void;
    const source = vi.fn(() => new Promise<TopPoolsSnapshot>((r) => (resolve = r)));
    vi.useFakeTimers();
    try {
      const tp = makeTopPools({ source, timeoutMs: 1_000, now: () => NOW });
      const first = tp({ chainId: 1, kind: "stable" });
      await vi.advanceTimersByTimeAsync(1_000);
      expect((await first).reason).toMatch(/timed out/);
      resolve(snap());
      await vi.advanceTimersByTimeAsync(0);
      const second = await tp({ chainId: 1, kind: "stable" });
      expect(second.pools.length).toBe(2);
      expect(source).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
