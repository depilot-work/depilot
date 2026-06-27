import { describe, it, expect } from "vitest";
import { planWithdraw, planWithdrawSimple } from "./withdraw";
import type { PositionView, PoolKey } from "@/lib/types";

const ZERO = "0x0000000000000000000000000000000000000000" as const;
const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" as const;
const USDT = "0xdAC17F958D2ee523a2206206994597C13D831ec7" as const;
const DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F" as const;
const RECIP = "0x1111111111111111111111111111111111111111" as const;
const SALT = "0xabc0000000000000000000000000000000000000000000000000000000000001" as const;

const k: PoolKey = { currency0: USDC, currency1: USDT, fee: 100, tickSpacing: 1, hooks: ZERO };
const pos = (over: Partial<PositionView> = {}): PositionView => ({
  salt: SALT,
  key: k,
  tickLower: -10,
  tickUpper: 10,
  liquidity: 1_000_000n,
  openedAt: 0n,
  sqrtPriceX96: 1n << 96n,
  amount0: 1_000_000_000n, // 1000 USDC (6dp)
  amount1: 500_000_000n, //  500 USDT (6dp)
  fees0: 0n,
  fees1: 0n,
  ...over,
});

describe("planWithdrawSimple — errors", () => {
  it("rejects a stable not in the pair", () => {
    const { params, error } = planWithdrawSimple({ position: pos(), requestedStable: DAI, amount: 1n, recipient: RECIP });
    expect(params).toBeUndefined();
    expect(error).toMatch(/not in this position/i);
  });

  it("rejects when the requested side holds nothing", () => {
    const { error } = planWithdrawSimple({ position: pos({ amount0: 0n }), requestedStable: USDC, amount: 1n, recipient: RECIP });
    expect(error).toMatch(/holds none/i);
  });

  it("rejects amount over the side principal", () => {
    const { error } = planWithdrawSimple({ position: pos(), requestedStable: USDC, amount: 1_000_000_001n, recipient: RECIP });
    expect(error).toMatch(/exceeds/i);
  });

  it("rejects a position with no liquidity", () => {
    const { error } = planWithdrawSimple({ position: pos({ liquidity: 0n }), requestedStable: USDC, amount: 1n, recipient: RECIP });
    expect(error).toMatch(/no liquidity/i);
  });
});

describe("planWithdrawSimple — sizing", () => {
  it("sizes liquidityToPull = ceil(amount*L/sideTotal) * (1+bufferBps), default 1%", () => {
    const { params } = planWithdrawSimple({ position: pos(), requestedStable: USDC, amount: 500_000_000n, recipient: RECIP });
    // ceil(500e6 * 1e6 / 1000e6)=500000 ; *10100/10000 = 505000
    expect(params?.pulls[0].liquidityToPull).toBe(505_000n);
    expect(params?.pulls[0].poolId).toBe(SALT);
    expect(params?.swaps).toEqual([]);
    expect(params?.reinvestRemainder).toBe(false);
    expect(params?.recipient).toBe(RECIP);
  });

  it("caps liquidityToPull at the position's total liquidity", () => {
    const { params } = planWithdrawSimple({ position: pos(), requestedStable: USDC, amount: 1_000_000_000n, recipient: RECIP });
    expect(params?.pulls[0].liquidityToPull).toBe(1_000_000n); // would be 1.01M, capped
  });

  it("selects currency1 when the requested stable is side 1", () => {
    const { params } = planWithdrawSimple({ position: pos(), requestedStable: USDT, amount: 250_000_000n, recipient: RECIP });
    // sideTotal=500e6 → ceil(250e6*1e6/500e6)=500000 → *1.01 = 505000
    expect(params?.pulls[0].liquidityToPull).toBe(505_000n);
    expect(params?.requestedStable).toBe(USDT);
  });

  it("respects a custom bufferBps", () => {
    const { params } = planWithdrawSimple({ position: pos(), requestedStable: USDC, amount: 100_000_000n, recipient: RECIP, bufferBps: 0 });
    // ceil(100e6*1e6/1000e6)=100000 ; *10000/10000 = 100000 (no buffer)
    expect(params?.pulls[0].liquidityToPull).toBe(100_000n);
  });
});

describe("planWithdraw — idle-first", () => {
  it("amount <= idle → pure idle drain (empty pulls)", () => {
    const { params, error } = planWithdraw({ idle: 500_000_000n, requestedStable: USDC, amount: 200_000_000n, recipient: RECIP });
    expect(error).toBeUndefined();
    expect(params?.pulls).toEqual([]);
    expect(params?.swaps).toEqual([]);
    expect(params?.amount).toBe(200_000_000n);
    expect(params?.requestedStable).toBe(USDC);
    expect(params?.recipient).toBe(RECIP);
  });

  it("amount == idle exactly → empty pulls", () => {
    const { params } = planWithdraw({ idle: 200_000_000n, requestedStable: USDC, amount: 200_000_000n, recipient: RECIP });
    expect(params?.pulls).toEqual([]);
  });

  it("no idle, no position → friendly error", () => {
    const { params, error } = planWithdraw({ idle: 0n, requestedStable: USDC, amount: 10n, recipient: RECIP });
    expect(params).toBeUndefined();
    expect(error).toMatch(/exceeds the idle balance/i);
  });

  it("amount > idle with a covering position → pulls the remainder, amount stays full", () => {
    // idle 100 USDC; want 300 → remainder 200 from the position (principal 1000 USDC)
    const { params, error } = planWithdraw({
      idle: 100_000_000n,
      position: pos(),
      requestedStable: USDC,
      amount: 300_000_000n,
      recipient: RECIP,
    });
    expect(error).toBeUndefined();
    expect(params?.amount).toBe(300_000_000n);
    expect(params?.pulls.length).toBe(1);
    expect(params?.pulls[0].liquidityToPull).toBeGreaterThan(0n);
  });

  it("amount > idle and remainder exceeds the position principal → error", () => {
    // idle 100; want 2000 → remainder 1900 > position USDC principal 1000
    const { params, error } = planWithdraw({
      idle: 100_000_000n,
      position: pos(),
      requestedStable: USDC,
      amount: 2_000_000_000n,
      recipient: RECIP,
    });
    expect(params).toBeUndefined();
    expect(error).toMatch(/exceeds/i);
  });
});
