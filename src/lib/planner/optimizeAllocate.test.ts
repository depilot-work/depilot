import { describe, it, expect } from "vitest";
import { optimizeAllocate, type OptimizePool } from "./optimizeAllocate";
import { poolIdOf } from "./allocate";
import type { PoolKey } from "@/lib/types";
import type { Address } from "viem";

const ZERO = "0x0000000000000000000000000000000000000000" as Address;
const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" as Address;
const USDT = "0xdAC17F958D2ee523a2206206994597C13D831ec7" as Address;
const DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F" as Address;

const key = (c0: Address, c1: Address): PoolKey => ({
  currency0: c0,
  currency1: c1,
  fee: 100,
  tickSpacing: 1,
  hooks: ZERO,
});
const pool = (c0: Address, c1: Address, liq: bigint): OptimizePool => ({
  poolId: poolIdOf(key(c0, c1)),
  currency0: c0,
  currency1: c1,
  liquidity: liq,
});
const lc = (a: string) => a.toLowerCase();
const sum = (r: Record<string, string>) => Object.values(r).reduce((s, v) => s + Number(v), 0);

describe("optimizeAllocate — auto mode", () => {
  it("weights by liquidity: deeper pool gets more", () => {
    const pools = [pool(USDC, USDT, 300n), pool(USDC, DAI, 100n)];
    const r = optimizeAllocate({
      pools,
      idleUsd: { [lc(USDC)]: 1000, [lc(USDT)]: 1000, [lc(DAI)]: 1000 },
      source: "auto",
      hasLiquidity: true,
    });
    const a = Number(r[pools[0].poolId]);
    const b = Number(r[pools[1].poolId]);
    expect(a).toBeGreaterThan(b);
    // ~3:1 ratio while buckets aren't binding
    expect(a / b).toBeCloseTo(3, 1);
  });

  it("funds a pool whose liquidity share is below 1e-6 of the total (regression: SCALE truncation)", () => {
    const USDE = "0x4c9edd5852cd905f086c759e8383e09bff1e68b3" as Address;
    // A huge frozen pool (no USDe idle) inflates the total so USDC/USDT's share is ~5e-7 — the old
    // Number(liq*1e6/total) rounded that to weight 0 and dropped the pool entirely.
    const giant = pool(USDE, USDT, 74_000_000_000_000_000_000_000n); // 7.4e22, unfundable
    const deep = pool(DAI, USDT, 3_000_000_000_000_000_000_000n); // 3e21, DAI-capped
    const tiny = pool(USDC, USDT, 38_000_000_000_000_000n); // 3.8e16 → share ~4.9e-7
    const r = optimizeAllocate({
      pools: [giant, deep, tiny],
      idleUsd: { [lc(USDT)]: 30, [lc(USDC)]: 20, [lc(DAI)]: 4, [lc(USDE)]: 0 },
      source: "auto",
      hasLiquidity: true,
    });
    expect(Number(r[tiny.poolId] ?? 0)).toBeGreaterThan(0); // was silently dropped before the fix
    expect(Number(r[deep.poolId] ?? 0)).toBeGreaterThan(0);
    expect(r[giant.poolId]).toBeUndefined(); // frozen — no USDe idle
    // Per-token spend (usd/2 each side) never exceeds idle → guard stays green.
    const spend: Record<string, number> = {};
    for (const p of [giant, deep, tiny]) {
      const u = Number(r[p.poolId] ?? 0);
      if (u <= 0) continue;
      spend[lc(p.currency0)] = (spend[lc(p.currency0)] ?? 0) + u / 2;
      spend[lc(p.currency1)] = (spend[lc(p.currency1)] ?? 0) + u / 2;
    }
    expect(spend[lc(USDC)]).toBeLessThanOrEqual(20 + 1e-6);
    expect(spend[lc(USDT)]).toBeLessThanOrEqual(30 + 1e-6);
    expect(spend[lc(DAI)]).toBeLessThanOrEqual(4 + 1e-6);
  });

  it("never overshoots a shared token bucket (USDC used by both pools)", () => {
    // Both pools draw USDC. USDC idle is the scarce side.
    const pools = [pool(USDC, USDT, 100n), pool(USDC, DAI, 100n)];
    const idleUsd = { [lc(USDC)]: 100, [lc(USDT)]: 1000, [lc(DAI)]: 1000 };
    const r = optimizeAllocate({ pools, idleUsd, source: "auto", hasLiquidity: true });
    // Each pool spends usd/2 of USDC; total USDC spend must not exceed 100.
    const usdcSpend = (Number(r[pools[0].poolId] ?? 0) + Number(r[pools[1].poolId] ?? 0)) / 2;
    expect(usdcSpend).toBeLessThanOrEqual(100 + 1e-6);
    // With 100 USDC and plenty of the other sides, the fill is USDC-bound: ~200 total USD.
    expect(sum(r)).toBeCloseTo(200, 0);
  });

  it("equal weights when hasLiquidity is false", () => {
    const pools = [pool(USDC, USDT, 999n), pool(USDC, DAI, 1n)];
    const r = optimizeAllocate({
      pools,
      idleUsd: { [lc(USDC)]: 1000, [lc(USDT)]: 1000, [lc(DAI)]: 1000 },
      source: "auto",
      hasLiquidity: false,
    });
    expect(Number(r[pools[0].poolId])).toBeCloseTo(Number(r[pools[1].poolId]), 2);
  });

  it("equal weights when every pool has zero liquidity", () => {
    const pools = [pool(USDC, USDT, 0n), pool(USDC, DAI, 0n)];
    const r = optimizeAllocate({
      pools,
      idleUsd: { [lc(USDC)]: 1000, [lc(USDT)]: 1000, [lc(DAI)]: 1000 },
      source: "auto",
      hasLiquidity: true,
    });
    expect(Number(r[pools[0].poolId])).toBeCloseTo(Number(r[pools[1].poolId]), 2);
  });

  it("a zero-liquidity pool among funded ones gets nothing", () => {
    const pools = [pool(USDC, USDT, 100n), pool(USDC, DAI, 0n)];
    const r = optimizeAllocate({
      pools,
      idleUsd: { [lc(USDC)]: 1000, [lc(USDT)]: 1000, [lc(DAI)]: 1000 },
      source: "auto",
      hasLiquidity: true,
    });
    expect(r[pools[1].poolId]).toBeUndefined();
    expect(Number(r[pools[0].poolId])).toBeGreaterThan(0);
  });

  it("pool whose token has no idle gets nothing", () => {
    const pools = [pool(USDC, USDT, 100n), pool(USDC, DAI, 100n)];
    const r = optimizeAllocate({
      pools,
      idleUsd: { [lc(USDC)]: 1000, [lc(USDT)]: 1000 }, // no DAI idle
      source: "auto",
      hasLiquidity: true,
    });
    expect(r[pools[1].poolId]).toBeUndefined();
  });

  it("empty idle → {}", () => {
    const pools = [pool(USDC, USDT, 100n)];
    expect(optimizeAllocate({ pools, idleUsd: {}, source: "auto", hasLiquidity: true })).toEqual({});
  });

  it("no pools → {}", () => {
    expect(optimizeAllocate({ pools: [], idleUsd: { [lc(USDC)]: 100 }, source: "auto", hasLiquidity: true })).toEqual({});
  });

  it("skips out-of-range pools (inRange=false)", () => {
    const inR = pool(USDC, USDT, 100n);
    const outR = { ...pool(USDC, DAI, 100n), inRange: false };
    const r = optimizeAllocate({
      pools: [inR, outR],
      idleUsd: { [lc(USDC)]: 1000, [lc(USDT)]: 1000, [lc(DAI)]: 1000 },
      source: "auto",
      hasLiquidity: true,
    });
    expect(r[outR.poolId]).toBeUndefined();
    expect(Number(r[inR.poolId])).toBeGreaterThan(0);
  });

  it("all pools out of range → {}", () => {
    const pools = [
      { ...pool(USDC, USDT, 100n), inRange: false },
      { ...pool(USDC, DAI, 100n), inRange: false },
    ];
    expect(
      optimizeAllocate({ pools, idleUsd: { [lc(USDC)]: 1000, [lc(USDT)]: 1000, [lc(DAI)]: 1000 }, source: "auto", hasLiquidity: true }),
    ).toEqual({});
  });

  it("floors to 2 decimals", () => {
    const pools = [pool(USDC, USDT, 100n)];
    const r = optimizeAllocate({
      pools,
      idleUsd: { [lc(USDC)]: 33.3333, [lc(USDT)]: 33.3333 },
      source: "auto",
      hasLiquidity: true,
    });
    const v = r[pools[0].poolId];
    expect(v).toBeDefined();
    expect(v.split(".")[1]?.length ?? 0).toBeLessThanOrEqual(2);
  });
});

describe("optimizeAllocate — single-source mode", () => {
  it("splits only the source bucket, weighted, over eligible pools", () => {
    const pools = [pool(USDC, USDT, 300n), pool(USDC, DAI, 100n)];
    const r = optimizeAllocate({
      pools,
      idleUsd: { [lc(USDC)]: 400, [lc(USDT)]: 0, [lc(DAI)]: 0 },
      source: USDC,
      hasLiquidity: true,
    });
    // 3:1 weight over 400 USDC → 300 / 100
    expect(Number(r[pools[0].poolId])).toBeCloseTo(300, 0);
    expect(Number(r[pools[1].poolId])).toBeCloseTo(100, 0);
    expect(sum(r)).toBeCloseTo(400, 0);
  });

  it("skips pools that don't contain the source token", () => {
    const pools = [pool(USDC, USDT, 100n), pool(DAI, USDT, 100n)];
    const r = optimizeAllocate({
      pools,
      idleUsd: { [lc(USDC)]: 200 },
      source: USDC,
      hasLiquidity: true,
    });
    expect(r[pools[0].poolId]).toBeDefined();
    expect(r[pools[1].poolId]).toBeUndefined(); // no USDC in DAI/USDT
  });

  it("no source idle → {}", () => {
    const pools = [pool(USDC, USDT, 100n)];
    expect(
      optimizeAllocate({ pools, idleUsd: { [lc(USDT)]: 100 }, source: USDC, hasLiquidity: true }),
    ).toEqual({});
  });
});

// task_148 (audit U9): L is sqrt(x·y) in base units, so a DAI(18)/USDC(6) pool reads 10⁶× the L of a
// USDC(6)/USDT(6) pool of the same depth. With decimals the fill ranks them by depth instead.
describe("optimizeAllocate — depth across pairs of different decimals", () => {
  const withDec = (p: OptimizePool, dec0: number, dec1: number): OptimizePool => ({ ...p, dec0, dec1 });
  const idleUsd = { [lc(USDC)]: 1000, [lc(USDT)]: 1000, [lc(DAI)]: 1000 };

  it("weighs equal-depth pools equally once decimals are known", () => {
    // Both hold ~$1M a side: L = 1e6·√(10^dec0·10^dec1).
    const a = withDec(pool(USDC, USDT, 1_000_000n * 10n ** 6n), 6, 6);
    const b = withDec(pool(DAI, USDC, 1_000_000n * 10n ** 12n), 18, 6);
    const r = optimizeAllocate({ pools: [a, b], idleUsd, source: "auto", hasLiquidity: true });
    expect(Number(r[a.poolId]) / Number(r[b.poolId])).toBeCloseTo(1, 2);
  });

  it("without decimals it still ranks by raw L (the pre-task_148 behaviour)", () => {
    const a = pool(USDC, USDT, 1_000_000n * 10n ** 6n);
    const b = pool(DAI, USDC, 1_000_000n * 10n ** 12n);
    const r = optimizeAllocate({ pools: [a, b], idleUsd, source: "auto", hasLiquidity: true });
    expect(Number(r[a.poolId] ?? 0)).toBeLessThan(0.01);
  });

  it("the deeper 6/6 pool outweighs a shallower 18/6 pool whose raw L is far larger", () => {
    const a = withDec(pool(USDC, USDT, 3_000_000n * 10n ** 6n), 6, 6); // $3M
    const b = withDec(pool(DAI, USDC, 1_000_000n * 10n ** 12n), 18, 6); // $1M, 3·10⁵× the raw L
    const r = optimizeAllocate({ pools: [a, b], idleUsd, source: USDC, hasLiquidity: true });
    expect(Number(r[a.poolId]) / Number(r[b.poolId])).toBeCloseTo(3, 1);
  });

  it("one pool without decimals leaves the whole set on raw L rather than mixing scales", () => {
    const a = withDec(pool(USDC, USDT, 1_000_000n * 10n ** 6n), 6, 6);
    const b = pool(DAI, USDC, 1_000_000n * 10n ** 12n);
    const r = optimizeAllocate({ pools: [a, b], idleUsd, source: "auto", hasLiquidity: true });
    expect(Number(r[a.poolId] ?? 0)).toBeLessThan(0.01);
  });
});
