import { describe, expect, it } from "vitest";
import type { Address, Hex } from "viem";
import { getSqrtRatioAtTick } from "@/lib/planner/allocate";
import { evaluateManager, rangeVerdict, type CheckConfig, type ManagerSnap, type PositionSnap, type TokenInfo } from "./checks.js";

const USDC = "0x00000000000000000000000000000000000000c1" as Address;
const WETH = "0x00000000000000000000000000000000000000e1" as Address;
const tokens = new Map<string, TokenInfo>([
  [USDC.toLowerCase(), { symbol: "USDC", decimals: 6, usd: 1 }],
  [WETH.toLowerCase(), { symbol: "WETH", decimals: 18, usd: 2000 }],
]);
const cfg: CheckConfig = { rangeDwellSec: 1800, oracleDwellSec: 900, idleDwellSec: 21600, idleMinUsd: 10, minPositionUsd: 1 };

// sqrtPriceX96 at an exact tick — the pool's own value, so an edge is exactly an edge.
const sqrtAt = getSqrtRatioAtTick;

const pos = (over: Partial<PositionSnap> = {}): PositionSnap => ({
  salt: ("0x" + "11".repeat(32)) as Hex,
  poolId: ("0x" + "22".repeat(32)) as Hex,
  currency0: USDC,
  currency1: WETH,
  tickLower: -100,
  tickUpper: 100,
  liquidity: 10n ** 12n,
  sqrtPriceX96: sqrtAt(0),
  amount0: 50_000_000n, // $50
  amount1: 0n,
  ...over,
});
const mgr = (over: Partial<ManagerSnap> = {}): ManagerSnap => ({
  chainId: 42161,
  chainName: "Arbitrum One",
  manager: "0x3d536d021f75a96F46f2f07A5Ef6F59014D6dBDe",
  product: "volatile",
  oracleWired: false,
  positions: [pos()],
  idle: [],
  ...over,
});

describe("rangeVerdict", () => {
  it("is in range on [lower, upper)", () => {
    expect(rangeVerdict(pos({ sqrtPriceX96: sqrtAt(-100) })).inRange).toBe(true);
    expect(rangeVerdict(pos({ sqrtPriceX96: sqrtAt(100) - 1n })).inRange).toBe(true);
    expect(rangeVerdict(pos({ sqrtPriceX96: sqrtAt(-100) - 1n })).inRange).toBe(false);
  });
  it("is out at the upper edge itself — Uniswap's half-open range", () => {
    expect(rangeVerdict(pos({ sqrtPriceX96: sqrtAt(100) }))).toMatchObject({ inRange: false, side: "above" });
  });
  it("names the side and distance past the edge", () => {
    const v = rangeVerdict(pos({ sqrtPriceX96: sqrtAt(-200) }));
    expect(v).toMatchObject({ inRange: false, side: "below" });
    if (!v.inRange) expect(Math.abs(v.bps)).toBeCloseTo(99.5, 0); // 100 ticks ≈ 1%
  });
});

describe("evaluateManager", () => {
  it("is silent for a healthy position", () => {
    expect(evaluateManager(mgr(), tokens, cfg)).toEqual([]);
  });

  it("reports an out-of-range position under a key that does not move with the price", () => {
    const a = evaluateManager(mgr({ positions: [pos({ sqrtPriceX96: sqrtAt(300) })] }), tokens, cfg);
    const b = evaluateManager(mgr({ positions: [pos({ sqrtPriceX96: sqrtAt(900) })] }), tokens, cfg);
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ kind: "range", dwellSec: 1800 });
    expect(a[0].key).toBe(b[0].key);
    expect(a[0].text).toContain("USDC/WETH");
    expect(a[0].text).toContain("выше верхней");
  });

  it("ignores dust and closed positions", () => {
    const out = [
      pos({ sqrtPriceX96: sqrtAt(300), amount0: 100_000n }), // $0.10
      pos({ sqrtPriceX96: sqrtAt(300), liquidity: 0n }),
    ];
    expect(evaluateManager(mgr({ positions: out }), tokens, cfg)).toEqual([]);
  });

  it("still reports a position it cannot price — unknown is not dust", () => {
    const X = "0x00000000000000000000000000000000000000f1" as Address;
    const c = evaluateManager(mgr({ positions: [pos({ currency1: X, amount1: 5n, sqrtPriceX96: sqrtAt(-300) })] }), tokens, cfg);
    expect(c).toHaveLength(1);
    expect(c[0].text).toContain("оценки нет");
  });

  it("reports a blocked operator only where an oracle is wired", () => {
    const ref = { missing: [WETH], stale: [], maxSpotDeviationBps: 50 };
    expect(evaluateManager(mgr({ positions: [pos({ ref })] }), tokens, cfg)).toEqual([]);
    const c = evaluateManager(mgr({ oracleWired: true, positions: [pos({ ref })] }), tokens, cfg);
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ kind: "oracle" });
    expect(c[0].text).toContain("нет фида WETH");
  });

  it("reports a pool that left the oracle by more than the spot bound", () => {
    const ok = { missing: [], stale: [], tickExact: 30, maxSpotDeviationBps: 50 }; // 0.3% < 0.5%
    const bad = { missing: [], stale: [], tickExact: 80, maxSpotDeviationBps: 50 }; // 0.8%
    expect(evaluateManager(mgr({ oracleWired: true, positions: [pos({ ref: ok })] }), tokens, cfg)).toEqual([]);
    const c = evaluateManager(mgr({ oracleWired: true, positions: [pos({ ref: bad })] }), tokens, cfg);
    expect(c.map((x) => x.kind)).toEqual(["spot"]);
  });

  it("reports an oracle verdict once per pool, however many positions sit in it", () => {
    const bad = { missing: [], stale: [], tickExact: 80, maxSpotDeviationBps: 50 };
    const salts = ["33", "44", "55"].map((b) => ("0x" + b.repeat(32)) as Hex);
    const c = evaluateManager(mgr({ oracleWired: true, positions: salts.map((salt) => pos({ salt, ref: bad })) }), tokens, cfg);
    expect(c).toHaveLength(1);
    expect(c[0].text).toContain("(позиций: 3)");
  });

  it("reports idle over the USD threshold, counting only what it can price", () => {
    const X = "0x00000000000000000000000000000000000000f1" as Address;
    expect(evaluateManager(mgr({ idle: [{ currency: USDC, balance: 9_000_000n }, { currency: X, balance: 10n ** 30n }] }), tokens, cfg)).toEqual([]);
    const c = evaluateManager(mgr({ idle: [{ currency: WETH, balance: 10n ** 16n }] }), tokens, cfg); // $20
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ kind: "idle", dwellSec: 21600 });
    expect(c[0].text).toContain("WETH ≈ $20.00");
  });
});
