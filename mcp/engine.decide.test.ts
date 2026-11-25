import { describe, expect, it } from "vitest";
import type { Address, Hex } from "viem";
import { rangeOffReference } from "@/lib/oracleReference";
import { loadStrategy } from "./strategy.js";
import { candidateId, decide, hourlyVolatility, targetWidthTicks, type ManagerObs, type PositionObs } from "./engine.decide.js";

const H = 3_600_000;
const NOW = 1_800_000_000_000;
const FP = loadStrategy("envelop/follow-price", { packageVersion: "1.6.0", managerType: "volatile" });
const CP = loadStrategy("envelop/compound", { packageVersion: "1.6.0", managerType: "stable" });
const MANAGER = "0xd9c9b719a2ce51ac71996109c6f08d3e37597de8" as Address;
const WETH = "0x82af49447d8a07e3bd95bd0d56f35241523fbab1" as Address;
const USDC = "0xaf88d065e77c8cc2239327c5edb3a432268e5831" as Address;
const SALT = `0x${"aa".repeat(32)}` as Hex;

const key = { currency0: WETH, currency1: USDC, fee: 3000, tickSpacing: 60, hooks: "0x0000000000000000000000000000000000000000" as Address };
const pos = (over: Partial<PositionObs> = {}): PositionObs => ({
  salt: SALT,
  poolId: `0x${"bb".repeat(32)}` as Hex,
  key,
  tickLower: -600,
  tickUpper: 600,
  tick: 900, // out above by 301 ticks (margin 120)
  valueUsd: 100,
  feesUsd: 0.1,
  feeUsdPerDay: 0.5,
  ref: { tick: 900, tickExact: 900.4, maxMidOffsetBps: 10 },
  rec: { recenters: [], outSince: NOW - 2 * H },
  ...over,
});
const mgr = (positions: PositionObs[], over: Partial<ManagerObs> = {}): ManagerObs => ({
  chainId: 42161,
  manager: MANAGER,
  type: "volatile",
  label: "arb",
  positions,
  idle: [],
  opsUsd: { recenter: 0.03, allocate: 0.02, reinvest: 0.015 },
  rec: { ops: [], failures: 0, judgedAt: NOW },
  now: NOW,
  ...over,
});

/** Hourly ticks moving ±step each hour. */
const walk = (hours: number, step: number) => Array.from({ length: hours + 1 }, (_, i) => ({ t: NOW - (hours - i) * H, tick: (i % 2 ? step : -step) }));

describe("volatility and target width", () => {
  it("reads σ per hour from tick samples and needs a day before it narrows", () => {
    const v = hourlyVolatility(walk(48, 50), 0)!;
    // each hour moves 100 ticks: 100 × ln(1.0001) ≈ 0.01
    expect(v.sigma).toBeCloseTo(0.0102, 3);
    expect(v.hours).toBe(48);
    expect(targetWidthTicks({ sigma: v.sigma, hours: 12 }, FP.width, 60)).toBeUndefined();
    // 2 × 2 × 0.0102 × √24 / ln(1.0001) ≈ 2000 ticks → multiple of 120
    const w = targetWidthTicks(v, FP.width, 60)!;
    expect(w % 120).toBe(0);
    expect(w).toBeGreaterThan(1800);
    expect(w).toBeLessThan(2200);
  });
  it("clamps to minSpacings and maxPct", () => {
    expect(targetWidthTicks({ sigma: 0, hours: 48 }, FP.width, 60)).toBe(240);
    // maxPct 30 → ln(1.3)/ln(1.0001) ≈ 2624 → 2640
    expect(targetWidthTicks({ sigma: 1, hours: 48 }, FP.width, 60)).toBe(2640);
  });
});

describe("out_of_range", () => {
  it("recenters around the oracle reference, so an operator's range passes the mid check (24.10 regression)", () => {
    const d = decide(mgr([pos({ tick: 1000, ref: { tick: 900, tickExact: 900.4, maxMidOffsetBps: 10 } })]), FP);
    const c = d.candidates[0];
    expect(c?.spec.action).toBe("recenter");
    if (c.spec.action !== "recenter") throw new Error();
    expect(rangeOffReference(c.spec.tickLower, c.spec.tickUpper, { tick: 900, tickExact: 900.4, maxMidOffsetBps: 10 })).toBeUndefined();
    expect(c.spec.tickUpper - c.spec.tickLower).toBe(1200); // no samples → width kept
  });
  it("uses the volatility width once a day of samples exists", () => {
    const d = decide(mgr([pos({ vol: { sigma: 0.0102, hours: 48 } })]), FP);
    const c = d.candidates[0];
    if (c.spec.action !== "recenter") throw new Error();
    expect(c.spec.tickUpper - c.spec.tickLower).toBeGreaterThan(1800);
    expect(c.reason).toMatch(/volatility/);
  });
  it("holds inside the margin, before the dwell, in the cooldown", () => {
    expect(decide(mgr([pos({ tick: 650 })]), FP).holds[0].reason).toMatch(/margin/);
    expect(decide(mgr([pos({ rec: { recenters: [], outSince: NOW - 10 * 60_000 } })]), FP).holds[0].reason).toMatch(/10 min of 45/);
    expect(decide(mgr([pos({ rec: { recenters: [NOW - H], outSince: NOW - 2 * H } })]), FP).holds[0].reason).toMatch(/cooldown/);
  });
  it("starts the dwell clock on the first pass out of range and clears it back in range", () => {
    expect(decide(mgr([pos({ rec: { recenters: [] } })]), FP).positions[SALT].outSince).toBe(NOW);
    expect(decide(mgr([pos({ tick: 0 })]), FP).positions[SALT].outSince).toBeUndefined();
  });
  it("weighs the cost against the position's own fee rate", () => {
    // $0.01/day can never pay back 2 × ($0.03 gas + $0.15 swap fee) in 3 days
    expect(decide(mgr([pos({ feeUsdPerDay: 0.01 })]), FP).holds[0].reason).toMatch(/over 3 d/);
    // no history and no APR: value must be 50× the cost
    expect(decide(mgr([pos({ feeUsdPerDay: undefined, valueUsd: 1 })]), FP).holds[0].reason).toMatch(/no fee rate/);
    expect(decide(mgr([pos({ feeUsdPerDay: undefined, valueUsd: 100 })]), FP).candidates).toHaveLength(1);
  });
  it("hands a churning position to the brain", () => {
    const d = decide(mgr([pos({ rec: { recenters: [NOW - 20 * H, NOW - 15 * H, NOW - 5 * H], outSince: NOW - 2 * H } })]), FP);
    expect(d.candidates[0].judge).toBe("recenter_churn");
    expect(d.fired.find((f) => f.signal === "recenter_churn")?.mode).toBe("judge");
  });
  it("does nothing where the oracle cannot answer, and says so", () => {
    const d = decide(mgr([pos({ ref: { blocked: "feed for WETH stale" } })]), FP);
    expect(d.candidates).toHaveLength(0);
    expect(d.fired[0]).toMatchObject({ signal: "oracle_stale" });
  });
});

describe("width_off_target", () => {
  it("narrows an in-range position far wider than the target when the extra fees pay", () => {
    const wide = pos({ tick: 0, tickLower: -6000, tickUpper: 6000, vol: { sigma: 0.0102, hours: 48 }, feeUsdPerDay: 0.2 });
    const d = decide(mgr([wide]), FP);
    expect(d.candidates[0]).toMatchObject({ signal: "width_off_target" });
    expect(d.candidates[0].gainUsdPerDay).toBeGreaterThan(0.8);
  });
  it("leaves it without fee history (cannot price the narrower range)", () => {
    const wide = pos({ tick: 0, tickLower: -6000, tickUpper: 6000, vol: { sigma: 0.0102, hours: 48 }, feeUsdPerDay: undefined });
    expect(decide(mgr([wide]), FP).holds[0].reason).toMatch(/no fee history/);
  });
});

describe("idle_above", () => {
  const idle = [
    { currency: WETH, amount: 2_000_000_000_000_000n, decimals: 18, usd: 8 },
    { currency: USDC, amount: 1_000_000n, decimals: 6, usd: 1 },
  ];
  it("allocates idle onto an in-range position on the reference", () => {
    const p = pos({ tick: 900, tickLower: 300, tickUpper: 1500 });
    const d = decide(mgr([p], { idle }), FP);
    const c = d.candidates.find((x) => x.spec.action === "allocate_idle");
    expect(c?.spec).toMatchObject({ amount0: "2000000000000000", amount1: "1000000", tickLower: 300, tickUpper: 1500 });
  });
  it("not onto a position off the reference, and not under minUsd", () => {
    const off = pos({ tick: 0, ref: { tick: 900, tickExact: 900, maxMidOffsetBps: 10 } });
    expect(decide(mgr([off], { idle }), FP).holds.find((h) => h.signal === "idle_above")?.reason).toMatch(/on the reference/);
    expect(decide(mgr([pos({ tick: 900, tickLower: 300, tickUpper: 1500 })], { idle: [{ ...idle[1] }] }), FP).fired).toHaveLength(0);
  });
  it("waits for a recenter of the same position first", () => {
    const p = pos(); // out of range → recenter candidate
    const d = decide(mgr([p], { idle }), FP);
    expect(d.candidates.map((c) => c.spec.action)).toEqual(["recenter"]);
  });
});

describe("compound (Stable)", () => {
  it("reinvests fees worth five times the gas, then cools down for a day", () => {
    const sp = pos({ tick: 0, feesUsd: 0.1, rec: { recenters: [] } });
    const d = decide(mgr([sp], { type: "stable" }), CP);
    expect(d.candidates[0].spec).toMatchObject({ action: "reinvest", salt: SALT });
    expect(decide(mgr([{ ...sp, feesUsd: 0.05 }], { type: "stable" }), CP).candidates).toHaveLength(0);
    expect(decide(mgr([{ ...sp, rec: { recenters: [], reinvestAt: NOW - 2 * H } }], { type: "stable" }), CP).holds[0].reason).toMatch(/reinvested/);
  });
});

describe("compound (Stable): a fresh manager's first position", () => {
  const POOL = `0x${"cc".repeat(32)}` as Hex;
  const sKey = { currency0: USDC, currency1: WETH, fee: 8, tickSpacing: 1, hooks: key.hooks };
  const open = (over: Partial<PositionObs> = {}): PositionObs =>
    pos({ salt: POOL, poolId: POOL, key: sKey, tickLower: -50, tickUpper: 50, tick: 11, valueUsd: 0, feesUsd: 0, feeUsdPerDay: undefined, poolAprPct: 4, ref: { tick: 11, tickExact: 11, maxMidOffsetBps: 10 }, rec: { recenters: [] }, ...over });
  const usdc = (usd: number) => [{ currency: USDC, amount: BigInt(usd * 1e6), decimals: 6, usd }];
  it("opens the first position in an empty pool at its fixed range once it pays", () => {
    const d = decide(mgr([], { type: "stable", openable: [open()], idle: usdc(200) }), CP);
    const c = d.candidates.find((x) => x.spec.action === "allocate_idle");
    expect(c?.spec).toMatchObject({ salt: POOL, tickLower: -50, tickUpper: 50, amount0: "200000000", amount1: "0" });
    expect(c?.reason).toMatch(/first position/);
  });
  it("holds on the economics for a few dollars, and where the oracle cannot answer", () => {
    expect(decide(mgr([], { type: "stable", openable: [open()], idle: usdc(6) }), CP).holds.find((h) => h.signal === "idle_above")?.reason).toMatch(/over 3 d/);
    expect(decide(mgr([], { type: "stable", openable: [open({ ref: { blocked: "no feed" } })], idle: usdc(200) }), CP).holds.find((h) => h.signal === "idle_above")?.reason).toMatch(/no pool/);
  });
  it("a Volatile manager never opens from `openable` (its range is the operator's choice)", () => {
    expect(decide(mgr([], { openable: [open()], idle: usdc(200) }), FP).candidates).toHaveLength(0);
  });
});

describe("heartbeat and ids", () => {
  it("fires a heartbeat once a day", () => {
    expect(decide(mgr([], { rec: { ops: [], failures: 0, judgedAt: NOW - 25 * H } }), FP).fired[0]).toMatchObject({ signal: "heartbeat", mode: "judge" });
    expect(decide(mgr([], { rec: { ops: [], failures: 0, judgedAt: NOW - H } }), FP).fired).toHaveLength(0);
  });
  it("gives the same spec the same id whatever the key order or address case", () => {
    const a = candidateId({ action: "reinvest", chainId: 1, manager: MANAGER, salt: SALT });
    const b = candidateId({ salt: SALT.toUpperCase().replace("0X", "0x") as Hex, manager: MANAGER, chainId: 1, action: "reinvest" });
    expect(a).toBe(b);
    expect(a).not.toBe(candidateId({ action: "claim", chainId: 1, manager: MANAGER, salt: SALT }));
  });
});

describe("postSwapAmounts", () => {
  it("moves the sold side to the bought side at the price, less fee and cushion", async () => {
    const { postSwapAmounts } = await import("./engine.act.js");
    const Q96 = 1n << 96n;
    // price 4 (token1 per token0): √P = 2
    const r = postSwapAmounts(1000n, 0n, 2n * Q96, 3000, { zeroForOne: true, swapAmountIn: 500n });
    expect(r.amount0).toBe(500n);
    expect(r.amount1).toBe(1984n); // 2000 × (1 − 0.003 − 0.005)
    const back = postSwapAmounts(0n, 4000n, 2n * Q96, 3000, { zeroForOne: false, swapAmountIn: 2000n });
    expect(back).toEqual({ amount0: 496n, amount1: 2000n });
    expect(postSwapAmounts(7n, 9n, Q96, 500, undefined)).toEqual({ amount0: 7n, amount1: 9n });
  });
});
