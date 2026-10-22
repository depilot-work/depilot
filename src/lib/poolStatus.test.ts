import { describe, it, expect } from "vitest";
import { poolStatus, POOL_STATUS_TEXT, type PoolStatusInput } from "@/lib/poolStatus";

// sqrtPriceX96 for tick 0 (price 1). A position over [-60, 60) is in range there, [60, 120) is not.
const Q96 = 2n ** 96n;
const inPos = { sqrtPriceX96: Q96, tickLower: -60, tickUpper: 60 };
const outPos = { sqrtPriceX96: Q96, tickLower: 60, tickUpper: 120 };
const apr = (pct: number, windowDays = 1) => ({ pct, windowDays, source: "gateway" as const });
const live: PoolStatusInput = { sqrtPriceX96: Q96, liquidity: 10n ** 18n, positions: [], apr: apr(4.11) };

describe("poolStatus", () => {
  it("ok: live price, liquidity, fees — with the APR and its window in the label", () => {
    expect(poolStatus(live)).toEqual({ variant: "ok", pulse: false, label: "Healthy · fee APR 4.11% (24h)" });
    expect(poolStatus({ ...live, apr: apr(1.83, 14) }).label).toBe("Healthy · fee APR 1.83% (14d)");
    // A chain with no APR source still has a live price from the lens.
    expect(poolStatus({ ...live, apr: undefined }).label).toBe("Healthy");
  });

  it("bad: no active liquidity, or no price", () => {
    expect(poolStatus({ ...live, liquidity: 0n })).toMatchObject({ variant: "bad", label: POOL_STATUS_TEXT.noLiquidity });
    expect(poolStatus({ ...live, sqrtPriceX96: 0n })).toMatchObject({ variant: "bad", label: POOL_STATUS_TEXT.noLiquidity });
  });

  it("bad: the index refused the pool's record", () => {
    expect(poolStatus({ ...live, rejected: "impossible-balance" })).toMatchObject({ variant: "bad", label: POOL_STATUS_TEXT.rejected });
  });

  it("warn: any of the manager's positions in the pool is out of range", () => {
    expect(poolStatus({ ...live, positions: [inPos, outPos] })).toEqual({
      variant: "warn",
      pulse: true,
      label: `${POOL_STATUS_TEXT.outOfRange} · you have 2 positions`,
    });
  });

  it("idle: the APR resolved to zero", () => {
    expect(poolStatus({ ...live, apr: apr(0) })).toMatchObject({ variant: "idle", label: POOL_STATUS_TEXT.noFees });
  });

  it("ok without a price when the pool paid fees in the window", () => {
    expect(poolStatus({ apr: apr(2.5) })).toMatchObject({ variant: "ok", label: "Healthy · fee APR 2.50% (24h)" });
  });

  it("unknown: no price from the lens, or the APR still loading", () => {
    expect(poolStatus({ apr: undefined })).toEqual({ variant: "unknown", pulse: false, label: POOL_STATUS_TEXT.unknown });
    expect(poolStatus({ ...live, apr: undefined, aprPending: true })).toMatchObject({ variant: "unknown" });
  });

  it("first match wins: bad over warn over idle over ok", () => {
    const all: PoolStatusInput = { ...live, liquidity: 0n, positions: [outPos], apr: apr(0) };
    expect(poolStatus(all).variant).toBe("bad");
    expect(poolStatus({ ...all, liquidity: 1n }).variant).toBe("warn");
    expect(poolStatus({ ...all, liquidity: 1n, positions: [inPos] }).variant).toBe("idle");
    expect(poolStatus({ ...all, liquidity: 1n, positions: [inPos], apr: apr(2) }).variant).toBe("ok");
    // An out-of-range position is worth saying even before the APR answers.
    expect(poolStatus({ ...live, positions: [outPos], apr: undefined, aprPending: true }).variant).toBe("warn");
  });

  it("pulses whenever the manager holds a position, whatever the colour", () => {
    expect(poolStatus({ ...live, positions: [inPos] })).toEqual({
      variant: "ok",
      pulse: true,
      label: "Healthy · fee APR 4.11% (24h) · you have 1 position",
    });
    expect(poolStatus({ ...live, liquidity: 0n, positions: [inPos] })).toMatchObject({ variant: "bad", pulse: true });
    expect(poolStatus({ ...live, apr: apr(0), positions: [inPos] })).toMatchObject({ variant: "idle", pulse: true });
    // Positions still loading: no pulse yet, not a false "no position".
    expect(poolStatus({ ...live, positions: undefined }).pulse).toBe(false);
  });
});
