import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, it, expect, vi, afterEach } from "vitest";
import {
  looksStable,
  defaultTickRange,
  parityTick,
  rangeAroundTick,
  recenterAutoRanges,
  feeAprPct,
  fetchHooklessPools,
  fetchHooklessPoolsIndexed,
  fetchPool,
  impossibleBalance,
  isV4PoolId,
  PoolStatsRejected,
} from "./pools";
import { poolIdOf } from "@/lib/planner/allocate";
import { NATIVE_ADDRESS } from "@/lib/types";
import type { Address } from "viem";

const USDC = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
const USDT = "0xdac17f958d2ee523a2206206994597c13d831ec7";
const DAI = "0x6b175474e89094c44da98b954eedeac495271d0f";
const ZERO = "0x0000000000000000000000000000000000000000" as Address;
// A valid V4 poolId is bytes32 (0x + 64 hex); the subgraph keys pools by this. Since task_105 every
// subgraph row is checked against its id, so the fixture id is the real hash of the fixture key
// (USDC/USDT, fee 100, spacing 1, no hooks) rather than a placeholder.
const POOL_ID = poolIdOf({ currency0: USDC, currency1: USDT, fee: 100, tickSpacing: 1, hooks: ZERO });

// Our own price map (task_126): the shelf values each row's token amounts by it.
const PRICES = { [USDC]: 1, [USDT]: 1, [DAI]: 1 };
// A USDC/USDT 100 subgraph row; `over` replaces any field.
const row = (over: Record<string, unknown> = {}) => ({
  id: POOL_ID,
  feeTier: "100",
  tickSpacing: "1",
  hooks: "0x0000000000000000000000000000000000000000",
  totalValueLockedUSD: "1000000",
  totalValueLockedToken0: "500000",
  totalValueLockedToken1: "500000",
  token0: { id: USDC, symbol: "USDC", decimals: "6" },
  token1: { id: USDT, symbol: "USDT", decimals: "6" },
  poolDayData: [],
  ...over,
});

function mockFetch(payload: unknown, ok = true, status = 200) {
  const fn = vi.fn(async () => ({ ok, status, json: async () => payload }) as unknown as Response);
  vi.stubGlobal("fetch", fn);
  return fn;
}
function lastBody(fn: ReturnType<typeof vi.fn>, call = 0): string {
  return JSON.parse((fn.mock.calls[call][1] as RequestInit).body as string).query;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("isV4PoolId — V4-only marker", () => {
  it("true for a bytes32 poolId", () => {
    expect(isV4PoolId("0x" + "ab".repeat(32))).toBe(true);
    expect(isV4PoolId("0x" + "AB".repeat(32))).toBe(true); // case-insensitive
  });
  it("false for a 20-byte pool address (V2/V3) and other non-bytes32 shapes", () => {
    expect(isV4PoolId(USDC)).toBe(false); // 20-byte address
    expect(isV4PoolId("0xpool")).toBe(false);
    expect(isV4PoolId("0x" + "ab".repeat(31))).toBe(false); // 31 bytes
    expect(isV4PoolId("ab".repeat(32))).toBe(false); // no 0x
    expect(isV4PoolId(undefined)).toBe(false);
    expect(isV4PoolId(null)).toBe(false);
  });
});

describe("looksStable", () => {
  it.each(["USDC", "usdt", "DAI", "USDe", "FRAX", "usdc.e", "PYUSD"])("%s → true", (s) =>
    expect(looksStable(s)).toBe(true),
  );
  it.each(["WETH", "ETH", "WBTC", "PEPE", undefined])("%s → false", (s) =>
    expect(looksStable(s as string | undefined)).toBe(false),
  );
});

describe("feeAprPct — annualized fee APR", () => {
  it("dailyFees/tvl * 365 * 100", () => {
    expect(feeAprPct(100, 365000)).toBe(10); // 100/365000 * 365 * 100
    expect(feeAprPct(0, 1000)).toBe(0);
  });
  it("undefined when TVL is non-positive or missing", () => {
    expect(feeAprPct(50, 0)).toBeUndefined();
    expect(feeAprPct(50, undefined)).toBeUndefined();
    expect(feeAprPct(50, -1)).toBeUndefined();
  });
});

describe("defaultTickRange — symmetric, spacing*100 around the parity tick", () => {
  it.each([
    [1, -100, 100],
    [10, -1000, 1000],
    [60, -6000, 6000],
  ])("same/unknown decimals → centered on 0 (spacing %d)", (sp, lo, hi) =>
    expect(defaultTickRange(sp)).toEqual({ tickLower: lo, tickUpper: hi }),
  );

  it("same decimals → centered on 0", () => {
    expect(defaultTickRange(1, 6, 6)).toEqual({ tickLower: -100, tickUpper: 100 });
  });

  it("DAI(18)/USDT(6): centered on the negative parity tick, contains the live ~1:1 price", () => {
    const r = defaultTickRange(1, 18, 6);
    // 1:1 real value trades at tick ≈ -276324; the range must bracket it.
    expect(r.tickLower).toBeLessThan(-276000);
    expect(r.tickUpper).toBeLessThan(-276000);
    expect(r.tickUpper - r.tickLower).toBe(200); // spacing*100 each side
    expect(-276318).toBeGreaterThan(r.tickLower);
    expect(-276318).toBeLessThan(r.tickUpper);
  });

  it("PYUSD(6)/USDS(18): centered on the positive parity tick", () => {
    const r = defaultTickRange(1, 6, 18);
    expect(r.tickLower).toBeGreaterThan(276000);
    expect(276324).toBeGreaterThan(r.tickLower);
    expect(276324).toBeLessThan(r.tickUpper);
  });
});

describe("parityTick", () => {
  it("0 for matching / unknown decimals", () => {
    expect(parityTick(1, 6, 6)).toBe(0);
    expect(parityTick(1)).toBe(0);
    expect(parityTick(1, 18, undefined)).toBe(0);
  });
  it("negative when currency0 has more decimals, snapped to spacing", () => {
    const t = parityTick(1, 18, 6);
    expect(t).toBeLessThan(-276000);
    expect(Number.isInteger(t)).toBe(true);
  });
  it("sign flips with decimal order", () => {
    expect(parityTick(1, 6, 18)).toBe(-parityTick(1, 18, 6));
  });
  it("snaps to tickSpacing", () => {
    expect(Math.abs(parityTick(60, 18, 6) % 60)).toBe(0);
  });
  // `Number(undefined)` on a malformed API row yields NaN, which is not `== null` — it used to slip
  // past the decimals guard and poison the arithmetic.
  it("0 for an unusable tickSpacing or NaN decimals", () => {
    expect(parityTick(0, 18, 6)).toBe(0);
    expect(parityTick(NaN, 18, 6)).toBe(0);
    expect(parityTick(1, NaN, 6)).toBe(0);
    expect(parityTick(1, 18, NaN)).toBe(0);
  });
});

describe("rangeAroundTick", () => {
  it("centers ±spacing*100 on the snapped tick", () => {
    expect(rangeAroundTick(1, 0)).toEqual({ tickLower: -100, tickUpper: 100 });
    expect(rangeAroundTick(1, -276318)).toEqual({ tickLower: -276418, tickUpper: -276218 });
  });
  it("snaps the center to tickSpacing", () => {
    // tick 57 with spacing 10 → center 60 → [ -940, 1060 ]
    expect(rangeAroundTick(10, 57)).toEqual({ tickLower: -940, tickUpper: 1060 });
  });

  // Regression: a gateway pool whose tickSpacing could not be recovered from its poolId arrives as
  // 0, and `Math.round(tick / 0) * 0` is NaN. That NaN used to reach viem's int24 encoder and throw
  // `RangeError: The number NaN cannot be converted to a BigInt` out of a render, blanking the page.
  it("never returns NaN for an unusable tickSpacing", () => {
    for (const spacing of [0, NaN, -60, 1.5, Infinity]) {
      const r = rangeAroundTick(spacing, 57);
      expect(Number.isFinite(r.tickLower)).toBe(true);
      expect(Number.isFinite(r.tickUpper)).toBe(true);
    }
    // The degenerate range is deliberately invalid, so isValidPoolConfig rejects the pool.
    expect(rangeAroundTick(0, 57)).toEqual({ tickLower: 0, tickUpper: 0 });
  });

  it("never returns NaN for a non-finite tick", () => {
    expect(rangeAroundTick(10, NaN)).toEqual({ tickLower: 0, tickUpper: 0 });
    expect(rangeAroundTick(10, Infinity)).toEqual({ tickLower: 0, tickUpper: 0 });
  });
});

describe("recenterAutoRanges", () => {
  const mk = (currency0: Address, currency1: Address, over: Record<string, unknown> = {}) => ({
    currency0,
    currency1,
    fee: 68,
    tickSpacing: 1,
    tickLower: -100,
    tickUpper: 100,
    autoRange: true,
    ...over,
  });
  const idOf = (currency0: Address, currency1: Address) =>
    poolIdOf({ currency0, currency1, fee: 68, tickSpacing: 1, hooks: ZERO }).toLowerCase();

  it("re-centers an auto pool onto its live tick", () => {
    const items = [mk(DAI as Address, USDT as Address)];
    const out = recenterAutoRanges(items, { [idOf(DAI as Address, USDT as Address)]: -276318 });
    expect(out[0].tickLower).toBe(-276418);
    expect(out[0].tickUpper).toBe(-276218);
  });
  it("leaves hand-edited pools (autoRange=false) untouched", () => {
    const items = [mk(DAI as Address, USDT as Address, { autoRange: false })];
    const out = recenterAutoRanges(items, { [idOf(DAI as Address, USDT as Address)]: -276318 });
    expect(out[0].tickLower).toBe(-100);
  });
  it("returns the same reference when nothing changes (no tick / already centered)", () => {
    const items = [mk(DAI as Address, USDT as Address)];
    expect(recenterAutoRanges(items, {})).toBe(items); // no tick known
    const centered = recenterAutoRanges(items, { [idOf(DAI as Address, USDT as Address)]: -276318 });
    expect(recenterAutoRanges(centered, { [idOf(DAI as Address, USDT as Address)]: -276318 })).toBe(centered);
  });
});

describe("fetchHooklessPools", () => {
  it("returns [] (no fetch) when no subgraph key is configured", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "");
    const fn = mockFetch({});
    expect(await fetchHooklessPools(130, { stableOnly: true, prices: PRICES })).toEqual([]);
    expect(fn).not.toHaveBeenCalled();
  });

  it("pushes the stable/stable + fee filter into the GraphQL query and maps the result", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "k");
    const fn = mockFetch({
      data: {
        pools: [
          {
            id: POOL_ID,
            feeTier: "100",
            tickSpacing: "1",
            hooks: "0x0000000000000000000000000000000000000000",
            totalValueLockedUSD: "1234567",
            totalValueLockedToken0: "617283.5",
            totalValueLockedToken1: "617283.5",
            token0: { id: USDC, symbol: "USDC", decimals: "6" },
            token1: { id: USDT, symbol: "USDT", decimals: "6" },
            poolDayData: [{ feesUSD: "1234.567" }], // avg daily fees / tvl * 365 * 100 = 36.5%
          },
        ],
      },
    });
    const out = await fetchHooklessPools(130, { stableOnly: true, minTvlUsd: 1000, prices: PRICES });
    const q = lastBody(fn);
    expect(q).toContain("token0_in");
    expect(q).toContain("token1_in");
    // The fee cap is in the query (task_126); the TVL floor is not — it is applied to our own figure.
    expect(q).toContain('feeTier_lte: "100000"');
    expect(q).not.toContain("totalValueLockedUSD_gte");
    expect(q).toContain("first: 200");
    // The fortnight is asked for separately, for the rows that made the shelf only.
    expect(q).not.toContain("poolDayData");
    expect(lastBody(fn, 1)).toContain(`id_in: ["${POOL_ID}"]`);
    expect(lastBody(fn, 1)).toContain("poolDayData");
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      currency0: USDC,
      currency1: USDT,
      fee: 100,
      tickSpacing: 1,
      symbol0: "USDC",
      symbol1: "USDT",
      decimals0: 6,
      decimals1: 6,
      tvlUsd: 1234567,
    });
    expect(out[0].aprPct).toBeCloseTo(36.5, 6);
    // One daily point returned ⇒ the window is 1, not the 7 the query asked for.
    expect(out[0].aprWindowDays).toBe(1);
  });

  it("headlines the last complete day and keeps the fortnight beside it", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "k");
    mockFetch({
      data: {
        pools: [
          {
            id: POOL_ID,
            feeTier: "100",
            tickSpacing: "1",
            hooks: "0x0000000000000000000000000000000000000000",
            totalValueLockedUSD: "1000000",
            totalValueLockedToken0: "500000",
            totalValueLockedToken1: "500000",
            token0: { id: USDC, symbol: "USDC", decimals: "6" },
            token1: { id: USDT, symbol: "USDT", decimals: "6" },
            poolDayData: Array.from({ length: 7 }, () => ({ feesUSD: "100" })),
          },
        ],
      },
    });
    const out = await fetchHooklessPools(130, { stableOnly: true, prices: PRICES });
    // The headline is one day on every source since task_083 — the wizard and the position card
    // cannot show one pool as "14d" on one screen and "24h" on another.
    expect(out[0].aprWindowDays).toBe(1);
    expect(out[0].aprPct).toBeCloseTo(3.65, 6); // 100/1e6 * 365 * 100
    // The smoothed figure survives with the real day count behind it — 7 returned, not the 14 asked.
    expect(out[0].aprAvgWindowDays).toBe(7);
    expect(out[0].aprAvgPct).toBeCloseTo(3.65, 6);
  });

  it("leaves both the APR and its window undefined when the pool has no daily data", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "k");
    mockFetch({
      data: {
        pools: [
          {
            id: POOL_ID,
            feeTier: "100",
            tickSpacing: "1",
            hooks: "0x0000000000000000000000000000000000000000",
            totalValueLockedUSD: "1000000",
            totalValueLockedToken0: "500000",
            totalValueLockedToken1: "500000",
            token0: { id: USDC, symbol: "USDC", decimals: "6" },
            token1: { id: USDT, symbol: "USDT", decimals: "6" },
            poolDayData: [],
          },
        ],
      },
    });
    const out = await fetchHooklessPools(130, { stableOnly: true, prices: PRICES });
    expect(out[0].aprPct).toBeUndefined();
    expect(out[0].aprWindowDays).toBeUndefined();
  });

  it("omits the token_in filter on the non-stable path", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "k");
    const fn = mockFetch({ data: { pools: [] } });
    await fetchHooklessPools(130, { stableOnly: false, prices: PRICES });
    expect(lastBody(fn)).not.toContain("token0_in");
  });

  // A full key-recovery sweep (~14k keccaks). 0.6 s bare on Node 20 and 24 alike; under v8 coverage
  // 1.7 s on Node 20 but 5.1 s on Node 24 (V8 13.6 instruments the hot loop far more heavily) — past
  // vitest's 5 s default. The budget is for the instrumentation, not the code (task_160).
  it("recovers the PoolKey when feeTier is an effective fee, and drops a row no key reproduces (task_105)", { timeout: 20_000 }, async () => {
    // Both rows are real Base subgraph output (2026-09-13/16). The first is ETH/WOFI: feeTier 10990
    // with tickSpacing 200, while the key that hashes to the id is fee 10000 — an allocation built
    // from the row as reported would revert with UnknownPool. The second, ETH/jUSDC at 900100/18000,
    // reproduces from no hookless key at all.
    vi.stubEnv("THEGRAPH_API_KEY", "k");
    const WOFI = "0xb2000000000000000000003a911b5112fb5a1df7";
    const JUSDC = "0x944766f715b51967e56afde5f0aa76ceacc9e7f9";
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockFetch({
      data: {
        pools: [
          {
            id: "0x534b0833e499146d66fc2af394f1fbcd54b7530edfc4114ca437f2ded77f0b79",
            feeTier: "10990",
            tickSpacing: "200",
            hooks: "0x0000000000000000000000000000000000000000",
            totalValueLockedUSD: "109.56",
            totalValueLockedToken0: "0.02",
            totalValueLockedToken1: "1000",
            token0: { id: ZERO, symbol: "ETH", decimals: "18" },
            token1: { id: WOFI, symbol: "WOFI", decimals: "18" },
            poolDayData: [],
          },
          {
            id: "0x45b5071121b28bd8945d169f63ab834860a741f523c85d8df17032ffd9523ced",
            feeTier: "900100",
            tickSpacing: "18000",
            hooks: "0x0000000000000000000000000000000000000000",
            totalValueLockedUSD: "34259393.78",
            totalValueLockedToken0: "1",
            totalValueLockedToken1: "1000",
            token0: { id: ZERO, symbol: "ETH", decimals: "18" },
            token1: { id: JUSDC, symbol: "jUSDC", decimals: "6" },
            poolDayData: [],
          },
        ],
      },
    });
    // Native ETH is priced by the chain's WETH (task_126), as positions are.
    const prices = { "0x4200000000000000000000000000000000000006": 4000, [WOFI]: 0.03, [JUSDC]: 1 };
    const out = await fetchHooklessPools(8453, { stableOnly: false, prices });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ fee: 10000, tickSpacing: 200, symbol1: "WOFI", tvlUsd: 110 });
    expect(poolIdOf({ currency0: NATIVE_ADDRESS, currency1: WOFI, fee: 10000, tickSpacing: 200, hooks: ZERO })).toBe(out[0].poolId);
    // The drop is counted, not swallowed.
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(warn.mock.calls[0][0]))).toMatchObject({ evt: "discovery.poolkey.unresolved", chainId: 8453, dropped: 1, kept: 1 });
    warn.mockRestore();
  });

  it("caps TVL at the top of the query too: a $23T pricing artefact must not lead the list", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "k");
    const fn = mockFetch({ data: { pools: [] } });
    await fetchHooklessPools(8453, { stableOnly: false, prices: PRICES });
    expect(lastBody(fn)).toContain('totalValueLockedUSD_lt: "10000000000"');
  });

  it("drops non-V4 pools (address-length id) — V4-only", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "k");
    mockFetch({
      data: {
        pools: [
          {
            id: USDC, // 20-byte address → not a V4 poolId
            feeTier: "3000",
            tickSpacing: "60",
            hooks: "0x0000000000000000000000000000000000000000",
            totalValueLockedUSD: "9999999",
            token0: { id: USDC, symbol: "USDC", decimals: "6" },
            token1: { id: DAI, symbol: "DAI", decimals: "18" },
          },
          {
            id: POOL_ID, // valid V4 poolId → kept
            feeTier: "100",
            tickSpacing: "1",
            hooks: "0x0000000000000000000000000000000000000000",
            totalValueLockedUSD: "1000",
            totalValueLockedToken0: "500",
            totalValueLockedToken1: "500",
            token0: { id: USDC, symbol: "USDC", decimals: "6" },
            token1: { id: USDT, symbol: "USDT", decimals: "6" },
          },
        ],
      },
    });
    const out = await fetchHooklessPools(130, { stableOnly: false, prices: PRICES });
    expect(out).toHaveLength(1);
    expect(out[0].poolId).toBe(POOL_ID);
  });

  it("returns indexedAt beside the list, and asks each day for its date (task_121)", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "k");
    const fn = mockFetch({ data: { _meta: { block: { number: 1, timestamp: 1789811383 } }, pools: [] } });
    const r = await fetchHooklessPoolsIndexed(130, { stableOnly: true, prices: PRICES });
    expect(r).toEqual({ pools: [], indexedAt: 1789811383, rejected: [] });
    // Nothing on the shelf, nothing to ask the fortnight for.
    expect(fn).toHaveBeenCalledTimes(1);
    mockFetch({ data: { _meta: { block: { number: 1, timestamp: 1789811383 } }, pools: [row()] } });
    const fn2 = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    await fetchHooklessPoolsIndexed(130, { stableOnly: true, prices: PRICES });
    expect(lastBody(fn2, 1)).toContain("{ date feesUSD }");
  });

  // task_158: Base's indexer answers any stable window in 4.5–11 s; the window gets ten seconds there.
  it("gives the window query a per-chain budget: fifteen seconds on Base, five elsewhere", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "k");
    const timeout = vi.spyOn(AbortSignal, "timeout");
    mockFetch({ data: { _meta: { block: { number: 1, timestamp: 1789811383 } }, pools: [] } });
    await fetchHooklessPoolsIndexed(8453, { stableOnly: true, prices: PRICES });
    expect(timeout).toHaveBeenLastCalledWith(15_000);
    await fetchHooklessPoolsIndexed(1, { stableOnly: true, prices: PRICES });
    expect(timeout).toHaveBeenLastCalledWith(5_000);
    timeout.mockRestore();
  });

  it("throws a clean error on a non-ok response", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "k");
    mockFetch({}, false, 502);
    await expect(fetchHooklessPools(130, { stableOnly: true, prices: PRICES })).rejects.toThrow(/502/);
  });
});

describe("fetchHooklessPools values rows by our prices, not the index's (task_126)", () => {
  it("prices the amounts and ignores the index's USD figure", async () => {
    // USDC/1xUSDC on Ethereum: 2 transactions, $1 of lifetime volume, "$1 000 049 998" in the index.
    vi.stubEnv("THEGRAPH_API_KEY", "k");
    mockFetch({ data: { pools: [row({ totalValueLockedUSD: "1000049998", totalValueLockedToken0: "30", totalValueLockedToken1: "20" })] } });
    const out = await fetchHooklessPools(1, { stableOnly: false, prices: PRICES });
    expect(out[0].tvlUsd).toBe(50);
  });

  it("rejects a negative token balance as `negative` — not $0, not silence", async () => {
    // USDT/USDS on Ethereum: tvlToken0 −51.5T in the index, tvlUsd −$51.5T. The old floor dropped it
    // without a trace; now it is an outcome the caller logs and backfills.
    vi.stubEnv("THEGRAPH_API_KEY", "k");
    mockFetch({ data: { pools: [row({ totalValueLockedUSD: "-51535231691181.54", totalValueLockedToken0: "-51535292681436.4", totalValueLockedToken1: "61041151.33" })] } });
    const r = await fetchHooklessPoolsIndexed(1, { stableOnly: false, prices: PRICES });
    expect(r.pools).toEqual([]);
    expect(r.rejected).toEqual([{ poolId: POOL_ID, symbol0: "USDC", symbol1: "USDT", reason: "negative" }]);
  });

  it("rejects a token without a price as `unpriced`", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "k");
    const RYY = "0xffffffffffffffffffffffffffffffffffffffff";
    const id = poolIdOf({ currency0: USDC, currency1: RYY, fee: 3000, tickSpacing: 60, hooks: ZERO });
    mockFetch({
      data: {
        pools: [
          row({ id, feeTier: "3000", tickSpacing: "60", totalValueLockedUSD: "3193715395", totalValueLockedToken0: "0.000015", totalValueLockedToken1: "3193715395", token1: { id: RYY, symbol: "RYY", decimals: "18" } }),
        ],
      },
    });
    const r = await fetchHooklessPoolsIndexed(1, { stableOnly: false, prices: PRICES });
    expect(r.pools).toEqual([]);
    expect(r.rejected).toEqual([{ poolId: id, symbol0: "USDC", symbol1: "RYY", reason: "unpriced" }]);
  });

  it("still takes an effective feeTier (625 for a 500 pool, task_105) — under the query's fee cap", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "k");
    const id = poolIdOf({ currency0: USDC, currency1: USDT, fee: 500, tickSpacing: 10, hooks: ZERO });
    mockFetch({ data: { pools: [row({ id, feeTier: "625", tickSpacing: "10" })] } });
    const out = await fetchHooklessPools(42161, { stableOnly: false, prices: PRICES });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ poolId: id, fee: 500, tickSpacing: 10, tvlUsd: 1_000_000 });
  });

  it("orders and floors by our figure, and cuts to `first` after judging", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "k");
    const DAI_USDC = poolIdOf({ currency0: DAI, currency1: USDC, fee: 100, tickSpacing: 1, hooks: ZERO });
    const DUST = poolIdOf({ currency0: DAI, currency1: USDC, fee: 500, tickSpacing: 10, hooks: ZERO });
    const dai = { id: DAI, symbol: "DAI", decimals: "18" };
    const usdc = { id: USDC, symbol: "USDC", decimals: "6" };
    mockFetch({
      data: {
        pools: [
          // The index's order: its biggest figure first. Ours says the opposite.
          row({ totalValueLockedUSD: "9000000", totalValueLockedToken0: "1000", totalValueLockedToken1: "1000" }),
          row({ id: DAI_USDC, token0: dai, token1: usdc, totalValueLockedUSD: "10", totalValueLockedToken0: "40000", totalValueLockedToken1: "40000" }),
          row({ id: DUST, feeTier: "500", tickSpacing: "10", token0: dai, token1: usdc, totalValueLockedUSD: "5000", totalValueLockedToken0: "100", totalValueLockedToken1: "100" }),
        ],
      },
    });
    const out = await fetchHooklessPools(1, { stableOnly: false, minTvlUsd: 1000, first: 1, prices: PRICES });
    expect(out.map((p) => [p.poolId, p.tvlUsd])).toEqual([[DAI_USDC, 80_000]]);
  });
});

describe("impossibleBalance (task_125)", () => {
  it("accepts zero and positive balances, names every negative field", () => {
    expect(impossibleBalance({ tvlUsd: 0, tvlToken0: 0, tvlToken1: 0 })).toBeUndefined();
    expect(impossibleBalance({ tvlUsd: 1, tvlToken0: 1, tvlToken1: 1 })).toBeUndefined();
    expect(impossibleBalance({ tvlUsd: -1, tvlToken0: 1, tvlToken1: -2 })).toBe("tvlUsd -1, tvlToken1 -2");
    // NaN from a malformed field is not a balance (task_155, as pricedTvlUsd already held).
    expect(impossibleBalance({ tvlUsd: 1, tvlToken0: Number.NaN, tvlToken1: 1 })).toBe("tvlToken0 NaN");
  });
});

describe("fetchPool", () => {
  it("returns null when no subgraph key is configured", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "");
    expect(await fetchPool(130, "0xpool", { prices: PRICES })).toBeNull();
  });

  it("maps a full pool incl. bigint liquidity, tick, and day data; normalizes zero→native", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "k");
    mockFetch({
      data: {
        pool: {
          id: POOL_ID,
          feeTier: "100",
          tickSpacing: "1",
          hooks: "0x0000000000000000000000000000000000000000",
          liquidity: "123456789012345",
          tick: "-276324",
          token0Price: "1.0001",
          token1Price: "0.9999",
          volumeUSD: "5000",
          feesUSD: "12",
          txCount: "42",
          totalValueLockedUSD: "999",
          totalValueLockedToken0: "500",
          totalValueLockedToken1: "499",
          createdAtTimestamp: "1700000000",
          token0: { id: "0x0000000000000000000000000000000000000000", symbol: "ETH", decimals: "18" },
          token1: { id: USDC, symbol: "USDC", decimals: "6" },
          poolDayData: [{ date: 1700000000, volumeUSD: "100", feesUSD: "1", tvlUSD: "999" }],
        },
      },
    });
    // Native ETH is priced as the chain's WETH, as on the shelf; 500 ETH × 1 + 499 USDC ≈ the index's 999.
    const p = await fetchPool(130, "0xPOOL", { prices: { ...PRICES, "0x4200000000000000000000000000000000000006": 1 } });
    expect(p?.liquidity).toBe(123456789012345n);
    expect(p?.tvlUsd).toBe(999);
    expect(p?.tick).toBe(-276324);
    expect(p?.currency0).toBe(NATIVE_ADDRESS);
    expect(p?.days).toEqual([{ date: 1700000000, volumeUsd: 100, feesUsd: 1, tvlUsd: 999 }]);
  });

  it("returns null when the pool is absent", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "k");
    mockFetch({ data: { pool: null } });
    expect(await fetchPool(130, "0xpool", { prices: PRICES })).toBeNull();
  });

  it("returns null for a non-V4 pool id (address-length) — V4-only", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "k");
    mockFetch({ data: { pool: { id: USDC, token0: {}, token1: {} } } });
    expect(await fetchPool(130, USDC, { prices: PRICES })).toBeNull();
  });

  // The pool page and the shelf must name one fee for one pool (task_122). Arbitrum's subgraph
  // reports 625 for a 500/10 pool and 3499 for 3000/60; the shelf has recovered the key since
  // task_105, the page printed 0.0625 % as is.
  const poolRow = (id: string, feeTier: string, tickSpacing: string, hooks = ZERO) => ({
    id,
    feeTier,
    tickSpacing,
    hooks,
    liquidity: "1",
    tick: "0",
    token0Price: "1",
    token1Price: "1",
    volumeUSD: "0",
    feesUSD: "0",
    txCount: "0",
    totalValueLockedUSD: "1",
    totalValueLockedToken0: "1",
    totalValueLockedToken1: "0",
    createdAtTimestamp: "1700000000",
    token0: { id: USDC, symbol: "USDC", decimals: "6" },
    token1: { id: USDT, symbol: "USDT", decimals: "6" },
    poolDayData: [],
  });

  // task_125: the official Ethereum V4 subgraph, 2026-09-22 — USDT/USDS booked at −51.5T USDT, and
  // ETH/USDC at −5,630 ETH behind a sane-looking $13.9M.
  it("refuses a negative token balance as impossible-balance, not as a missing pool", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "k");
    mockFetch({
      data: {
        pool: {
          ...poolRow(POOL_ID, "100", "1"),
          totalValueLockedUSD: "-51535231691181.54",
          totalValueLockedToken0: "-51535292681436.4",
          totalValueLockedToken1: "61041151.33",
        },
      },
    });
    const err = await fetchPool(1, POOL_ID, { prices: PRICES }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PoolStatsRejected);
    expect((err as PoolStatsRejected).reason).toBe("impossible-balance");
    expect((err as PoolStatsRejected).detail).toBe("tvlUsd -51535231691181.54, tvlToken0 -51535292681436.4");
  });

  it("refuses a negative token side even when the USD total looks plausible", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "k");
    mockFetch({
      data: {
        pool: {
          ...poolRow(POOL_ID, "100", "1"),
          totalValueLockedUSD: "13866795.77",
          totalValueLockedToken0: "-5630.377995902744",
          totalValueLockedToken1: "29209943.22",
        },
      },
    });
    await expect(fetchPool(1, POOL_ID, { prices: PRICES })).rejects.toThrow(/^impossible-balance: tvlToken0 -5630/);
  });

  // task_155: the page took `totalValueLockedUSD` as is while the shelf had refused it since task_126.
  // USDC/RYY on Base, 2026-10-01: 0.000015 USDC beside 3.19B RYY, which the index priced at $1.
  const RYY = "0x00000000000000000000000000000000000000aa";
  const ryyRow = (over: Record<string, unknown> = {}) => ({
    ...poolRow(POOL_ID, "100", "1"),
    totalValueLockedUSD: "3193715395.8147745",
    totalValueLockedToken0: "0.000015",
    totalValueLockedToken1: "3193715395.81458",
    token1: { id: RYY, symbol: "RYY", decimals: "18" },
    poolDayData: [{ date: 1_700_000_000, volumeUSD: "0", feesUSD: "0", tvlUSD: "3193715395.81" }],
    ...over,
  });

  it("values TVL by our prices, and leaves it out — naming the token — when one has none", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "k");
    mockFetch({ data: { pool: ryyRow() } });
    const p = await fetchPool(8453, POOL_ID, { prices: PRICES });
    expect(p?.tvlUsd).toBeUndefined();
    expect(p?.unpriced).toEqual(["RYY"]);
    // The index's day figures go with its current one: no "$3.19B" rows under a "—" headline.
    expect(p?.days[0]).not.toHaveProperty("tvlUsd");
  });

  it("refuses our own valuation above the plausibility ceiling as implausible", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "k");
    mockFetch({ data: { pool: ryyRow() } });
    const err = await fetchPool(8453, POOL_ID, { prices: { ...PRICES, [RYY]: 4 } }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PoolStatsRejected);
    expect((err as PoolStatsRejected).reason).toBe("implausible");
  });

  it("keeps the index's day TVL only where its current figure agrees with ours", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "k");
    const sane = { totalValueLockedUSD: "1000", totalValueLockedToken0: "500", totalValueLockedToken1: "500" };
    const days = [{ date: 1_700_000_000, volumeUSD: "0", feesUSD: "1", tvlUSD: "990" }];
    mockFetch({ data: { pool: { ...poolRow(POOL_ID, "100", "1"), ...sane, poolDayData: days } } });
    const ok = await fetchPool(130, POOL_ID, { prices: PRICES });
    expect(ok?.tvlUsd).toBe(1000);
    expect(ok?.days[0].tvlUsd).toBe(990);
    // UPD/USDC on Arbitrum: the index's $101M against our $12k — its day rows are no better.
    mockFetch({ data: { pool: { ...poolRow(POOL_ID, "100", "1"), ...sane, totalValueLockedUSD: "101065856", poolDayData: days } } });
    const off = await fetchPool(130, POOL_ID, { prices: PRICES });
    expect(off?.tvlUsd).toBe(1000);
    expect(off?.days[0].tvlUsd).toBeUndefined();
  });

  it("does not leak a rejected price map when it returns before needing it", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "");
    expect(await fetchPool(130, POOL_ID, { prices: Promise.reject(new Error("gateway down")) })).toBeNull();
  });

  it("recovers the PoolKey fee when feeTier is an effective fee (625 → 500/10)", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "k");
    const id = poolIdOf({ currency0: USDC, currency1: USDT, fee: 500, tickSpacing: 10, hooks: ZERO });
    mockFetch({ data: { pool: poolRow(id, "625", "10") } });
    expect(await fetchPool(42161, id, { prices: PRICES })).toMatchObject({ fee: 500, tickSpacing: 10 });
  });

  it("carries the index's own clock as indexedAt, and asks for it (task_121)", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "k");
    const fn = mockFetch({ data: { _meta: { block: { number: 51511018, timestamp: 1789811383 } }, pool: poolRow(POOL_ID, "100", "1") } });
    const p = await fetchPool(130, POOL_ID, { prices: PRICES });
    expect(p?.indexedAt).toBe(1789811383);
    expect(lastBody(fn)).toContain("_meta { block { number timestamp } }");
    mockFetch({ data: { pool: poolRow(POOL_ID, "100", "1") } });
    expect((await fetchPool(130, POOL_ID, { prices: PRICES }))?.indexedAt).toBeUndefined();
  });

  it("gives the gateway a budget: a request that never answers is aborted (task_116)", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "k");
    const fn = vi.fn(async (_u: string, init?: RequestInit) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      return { ok: true, status: 200, json: async () => ({ data: { pool: null } }) } as unknown as Response;
    });
    vi.stubGlobal("fetch", fn);
    await fetchPool(1, POOL_ID, { prices: PRICES });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("keeps a verified feeTier as is", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "k");
    mockFetch({ data: { pool: poolRow(POOL_ID, "100", "1") } });
    expect(await fetchPool(130, POOL_ID, { prices: PRICES })).toMatchObject({ fee: 100, tickSpacing: 1 });
  });

  it("verifies a hooked pool against its own hooks address, and leaves fee out when nothing reproduces the id", async () => {
    vi.stubEnv("THEGRAPH_API_KEY", "k");
    const hooks = "0x00000000000000000000000000000000000000c0" as Address;
    const hooked = poolIdOf({ currency0: USDC, currency1: USDT, fee: 3000, tickSpacing: 60, hooks });
    mockFetch({ data: { pool: poolRow(hooked, "3000", "60", hooks) } });
    expect(await fetchPool(130, hooked, { prices: PRICES })).toMatchObject({ fee: 3000, tickSpacing: 60 });

    // An effective fee on a hooked pool: recovery only searches hookless keys, so the fee is unknown.
    mockFetch({ data: { pool: poolRow(hooked, "3499", "60", hooks) } });
    const p = await fetchPool(130, hooked, { prices: PRICES });
    expect(p?.fee).toBeUndefined();
    expect(p?.tickSpacing).toBe(60);
  });
});

// Один пул — одно окно, на всех экранах.
//
// До task_075 discovery просил `poolDayData(first: 7)`, а `fetchPool` — `first: 14`, поэтому мастер
// создания и карточка позиции показывали для ОДНОГО пула разные проценты. Окно ехало рядом с каждым
// числом честно, но пользователь, сравнивающий два экрана, видел два числа про один пул — ровно та
// путаница, против которой окно и вводили в task_031.
//
// Тестов, сравнивающих APR МЕЖДУ поверхностями, в проекте не было ни одного. Этот — первый.
describe("окно fee-APR одинаково у discovery и у одиночного пула", () => {
  const windowOf = (src: string): number[] =>
    [...src.matchAll(/poolDayData\(first:\s*(\d+)/g)].map((m) => Number(m[1]));

  it("оба запроса просят одно и то же число дней", async () => {
    // Путь от корня проекта, а не от `import.meta.url`: под jsdom он не файловый URL.
    const src = await readFile(resolve(process.cwd(), "src/lib/data/pools.ts"), "utf8");
    const windows = windowOf(src);
    expect(windows.length).toBeGreaterThanOrEqual(2);
    expect(new Set(windows).size).toBe(1);
  });
});
