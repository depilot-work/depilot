import { describe, expect, it } from "vitest";
import type { Address, Hex } from "viem";
import { optimizeVolatileAllocate, type OptimizeVolatilePool } from "@/lib/planner/optimizeVolatileAllocate";
import { fillBalanced } from "@/lib/planner/waterfill";

const A = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as Address; // USDC-like
const W = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as Address; // WETH-like
const K = "0xcccccccccccccccccccccccccccccccccccccccc" as Address; // WBTC-like
const lc = (a: Address) => a.toLowerCase();

function pool(id: string, c0: Address, c1: Address, liq: bigint, inRange = true): OptimizeVolatilePool {
  const poolId = ("0x" + id.repeat(64).slice(0, 64)) as Hex;
  return { poolId, rowId: `${poolId}:new`, currency0: c0, currency1: c1, liquidity: liq, inRange };
}

describe("optimizeVolatileAllocate", () => {
  it("balanced fill splits value across pools weighted by liquidity, respecting shared buckets", () => {
    // Same pair, different depth ⇒ both buckets shared, no leftover to redistribute: clean 3:1 weighting.
    const p1 = pool("1", A, W, 3n); // deeper
    const p2 = pool("2", A, W, 1n);
    const out = optimizeVolatileAllocate({
      pools: [p1, p2],
      idleUsd: { [lc(A)]: 1000, [lc(W)]: 1000 },
      hasLiquidity: true,
    });
    const v1 = Number(out[p1.rowId]);
    const v2 = Number(out[p2.rowId]);
    expect(v1 / v2).toBeGreaterThan(2.5);
    expect(v1 / v2).toBeLessThan(3.5);
    // Shared A bucket not overshot: A consumed = v1/2 + v2/2 <= 1000.
    expect(v1 / 2 + v2 / 2).toBeLessThanOrEqual(1000 + 1e-6);
  });

  it("deploys all idle across pools (Phase A + Phase B leave no idle stranded)", () => {
    const p1 = pool("1", A, W, 3n);
    const p2 = pool("2", A, K, 1n);
    const out = optimizeVolatileAllocate({
      pools: [p1, p2],
      idleUsd: { [lc(A)]: 1000, [lc(W)]: 1000, [lc(K)]: 1000 },
      hasLiquidity: true,
    });
    const total = Number(out[p1.rowId]) + Number(out[p2.rowId]);
    // All $3000 of idle deployed (balanced where possible, single-sided leftovers via Phase B).
    expect(total).toBeGreaterThan(3000 - 1);
    expect(total).toBeLessThanOrEqual(3000 + 1e-6);
  });

  it("single-sided idle still deploys via Phase B (pre-swap model)", () => {
    // Only WETH idle; USDC/WBTC empty. A WETH/USDC pool must still fill single-sided from WETH.
    const p1 = pool("1", A, W, 1n);
    const out = optimizeVolatileAllocate({
      pools: [p1],
      idleUsd: { [lc(W)]: 500, [lc(A)]: 0 },
      hasLiquidity: true,
    });
    // Phase A can't fill (USDC bucket empty); Phase B funds ~all WETH value 1:1.
    expect(Number(out[p1.rowId])).toBeGreaterThan(400);
    expect(Number(out[p1.rowId])).toBeLessThanOrEqual(500 + 1e-6);
  });

  it("skips out-of-range pools", () => {
    const p1 = pool("1", A, W, 1n, false); // out of range
    const p2 = pool("2", A, K, 1n, true);
    const out = optimizeVolatileAllocate({
      pools: [p1, p2],
      idleUsd: { [lc(A)]: 100, [lc(W)]: 100, [lc(K)]: 100 },
      hasLiquidity: true,
    });
    expect(out[p1.rowId]).toBeUndefined();
    expect(Number(out[p2.rowId])).toBeGreaterThan(0);
  });

  it("no liquidity source → equal weights", () => {
    const p1 = pool("1", A, W, 0n);
    const p2 = pool("2", A, K, 0n);
    const out = optimizeVolatileAllocate({
      pools: [p1, p2],
      idleUsd: { [lc(A)]: 1000, [lc(W)]: 1000, [lc(K)]: 1000 },
      hasLiquidity: false,
    });
    expect(Number(out[p1.rowId])).toBeCloseTo(Number(out[p2.rowId]), 2);
  });

  it("returns empty when there are no in-range pools", () => {
    const p1 = pool("1", A, W, 1n, false);
    expect(optimizeVolatileAllocate({ pools: [p1], idleUsd: { [lc(W)]: 100 }, hasLiquidity: true })).toEqual({});
  });

  // task_124: the row builder splits by the range, so the balanced phase must draw at the same rate.
  // Half/half here exhausts the 27% side at $540 and calls the rest "single-sided" — a figure the row
  // then funds with a pre-swap it did not need.
  it("balanced phase draws each bucket in the range's proportion", () => {
    const p1 = { ...pool("1", A, W, 1n), share0: 0.27 };
    const left = { [lc(A)]: 270, [lc(W)]: 730 };
    const x = [0];
    fillBalanced([p1], [1], left, x);
    expect(x[0]).toBeCloseTo(1000, 6);
    expect(left[lc(A)]).toBeCloseTo(0, 6);
    expect(left[lc(W)]).toBeCloseTo(0, 6);

    const half = { [lc(A)]: 270, [lc(W)]: 730 };
    const y = [0];
    fillBalanced([pool("1", A, W, 1n)], [1], half, y);
    expect(y[0]).toBeCloseTo(540, 6); // the pre-task_124 answer
  });
});
