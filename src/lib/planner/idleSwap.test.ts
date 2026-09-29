import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import type { ManagerPool } from "@/lib/types";
import { planIdleSwap, routeForPair } from "./idleSwap";

// The contract-level claim this module rests on: withdrawTo with NO pulls, one swap in a configured
// pool and recipient == the manager converts idle without the money leaving. These tests pin the
// SHAPE of that call — an empty `pulls`, an exact-input leg, `amount` used as a floor — because every
// one of those is a place where a plausible-looking change turns the call into something else:
// a positive amountSpecified silently becomes exact-output, and a recipient that is not the manager
// becomes a withdrawal.

const MANAGER = "0x60723973abf3bbc2ce7eb4400b728390d55e264b" as Address;
const USDC = "0xaf88d065e77c8cc2239327c5edb3a432268e5831" as Address;
const USDT = "0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9" as Address;
const DAI = "0xda10009cbd5d07dd0cecc66161fc93d7c9000da1" as Address;
const ZERO = "0x0000000000000000000000000000000000000000" as Address;

// 1:1 price — sqrt(1) · 2^96 — so expected output equals the input and the arithmetic stays readable.
const ONE = 79228162514264337593543950336n;

const pool = (c0: Address, c1: Address, fee = 100, liquidity = 1_000n, sqrtPriceX96 = ONE): ManagerPool => ({
  key: { currency0: c0, currency1: c1, fee, tickSpacing: 1, hooks: ZERO },
  sqrtPriceX96,
  liquidity,
});

// currency0 < currency1 by address, as v4 requires: USDC < DAI < USDT here.
const POOLS = [pool(USDC, USDT), pool(USDC, DAI, 500)];

const plan = (over: Partial<Parameters<typeof planIdleSwap>[0]> = {}) =>
  planIdleSwap({ pools: POOLS, from: USDC, to: USDT, amountIn: 1_000_000n, idleFrom: 5_000_000n, manager: MANAGER, ...over });

describe("planIdleSwap", () => {
  it("builds a pulls-free withdrawTo that pays back into the manager", () => {
    const { plan: p, error } = plan();
    expect(error).toBeUndefined();
    expect(p!.params.pulls).toEqual([]);
    expect(p!.params.recipient).toBe(MANAGER);
    expect(p!.params.requestedCurrency).toBe(USDT);
    expect(p!.params.swaps).toHaveLength(1);
  });

  it("sells exactly what was typed — an exact-INPUT leg", () => {
    const { plan: p } = plan({ amountIn: 250_000n });
    // Negative amountSpecified is exact-in. A positive one would be exact-output and would spend
    // whatever the purchase costs, which is not what "swap this much idle" means.
    expect(p!.params.swaps[0].amountSpecified).toBe(-250_000n);
    expect(p!.params.swaps[0].zeroForOne).toBe(true); // USDC is currency0 in the USDC/USDT pool
  });

  it("uses `amount` as a minimum output, discounted by slippage AND the pool's own fee", () => {
    const { plan: p } = plan({ amountIn: 1_000_000n, slippageBps: 25 });
    // 1:1 price ⇒ expected 1_000_000; floor = 1 − (25 + 100/100) bps = 1 − 26 bps.
    expect(p!.expectedOut).toBe(1_000_000n);
    expect(p!.feeBps).toBe(1);
    expect(p!.minOut).toBe((1_000_000n * (10_000n - 26n)) / 10_000n);
    expect(p!.params.amount).toBe(p!.minOut);
  });

  // task_112: "Expected" in the card was the spot figure, so it overstated every swap by the fee.
  it("offers a net expectation with the pool fee out, sitting between spot and the floor", () => {
    const { plan: p } = plan({ amountIn: 1_000_000n, slippageBps: 25, pools: [pool(USDC, USDT, 3000)] });
    expect(p!.netExpectedOut).toBe((1_000_000n * (10_000n - 30n)) / 10_000n);
    expect(p!.netExpectedOut).toBeLessThan(p!.expectedOut);
    expect(p!.netExpectedOut).toBeGreaterThan(p!.minOut);
    // …and the floor is still cut from spot, once, not from the net figure — no double fee.
    expect(p!.minOut).toBe((1_000_000n * (10_000n - 55n)) / 10_000n);
  });

  it("takes the fee from the pool key rather than assuming 0.3%", () => {
    // A flat fee assumption (the withdraw path's old +15 bps) is wrong both ways: a 0.05% pool must
    // not be discounted by a fee it does not charge, and a 1% pool must not under-shoot.
    const { plan: cheap } = plan({ pools: [pool(USDC, USDT, 500)] });
    const { plan: dear } = plan({ pools: [pool(USDC, USDT, 10_000)] });
    expect(cheap!.feeBps).toBe(5);
    expect(dear!.feeBps).toBe(100);
    expect(dear!.minOut).toBeLessThan(cheap!.minOut);
  });

  it("refuses a dynamic-fee pool instead of reading its flag as a fee", () => {
    // 0x800000 / 100 = 83 886 bps: the floor went negative and the plan said "too small to swap".
    const { plan: p, error } = plan({ pools: [pool(USDC, USDT, 0x800000)] });
    expect(p).toBeUndefined();
    expect(error).toMatch(/dynamic/);
  });

  it("bounds the price as well as the output", () => {
    const { plan: p } = plan({ slippageBps: 50 });
    // zeroForOne ⇒ the limit sits BELOW the live price.
    expect(p!.params.swaps[0].sqrtPriceLimitX96).toBe((ONE * 9_950n) / 10_000n);
  });

  it("routes through the deepest pool when the pair is configured twice", () => {
    const shallow = pool(USDC, USDT, 100, 1n);
    const deep = pool(USDC, USDT, 500, 10_000n);
    expect(routeForPair([shallow, deep], USDC, USDT)).toBe(deep);
    const { plan: p } = plan({ pools: [shallow, deep] });
    expect(p!.feeBps).toBe(5); // the deep one
  });

  it("says there is no route rather than inventing one", () => {
    // The manager's pool set is frozen at creation, so an unreachable pair is a permanent answer.
    const { error } = plan({ from: USDT, to: DAI });
    expect(error).toMatch(/No configured pool/);
  });

  it("refuses to spend more than the idle it was told about", () => {
    expect(plan({ amountIn: 6_000_000n, idleFrom: 5_000_000n }).error).toMatch(/exceeds the idle balance/);
  });

  it("refuses the degenerate inputs", () => {
    expect(plan({ amountIn: 0n }).error).toMatch(/Enter an amount/);
    expect(plan({ to: USDC }).error).toMatch(/two different currencies/);
    expect(plan({ pools: [pool(USDC, USDT, 100, 1_000n, 0n)] }).error).toMatch(/No live price/);
  });

  it("refuses an amount too small to leave a floor above zero", () => {
    // A floor of 0 would let the swap return nothing at all and still satisfy the contract's check.
    expect(plan({ amountIn: 1n }).error).toMatch(/too small/);
  });

  it("swaps the other direction when the input is currency1", () => {
    const { plan: p } = plan({ from: USDT, to: USDC });
    expect(p!.params.swaps[0].zeroForOne).toBe(false);
    expect(p!.params.swaps[0].sqrtPriceLimitX96).toBeGreaterThan(ONE); // limit sits ABOVE for one-for-zero
    expect(p!.params.requestedCurrency).toBe(USDC);
  });
});
