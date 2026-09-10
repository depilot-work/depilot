import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import type { PoolKey } from "@/lib/types";
import { sameCurrency, sharesCurrency, slotOf } from "./currency";

const ZERO = "0x0000000000000000000000000000000000000000" as Address;
const A = "0xaaaa000000000000000000000000000000000000" as Address;
const B = "0xbbbb000000000000000000000000000000000000" as Address;
const C = "0xcccc000000000000000000000000000000000000" as Address;

const key = (currency0: Address, currency1: Address): PoolKey => ({
  currency0,
  currency1,
  fee: 500,
  tickSpacing: 10,
  hooks: ZERO,
});

describe("sameCurrency", () => {
  // Addresses reach the planners from the lens, from the chain config and from the user, none of which
  // agree on case. A case-sensitive comparison here reads as "different token".
  it("ignores case", () => {
    expect(sameCurrency(A, A.toUpperCase() as Address)).toBe(true);
  });

  it("is false for different tokens", () => {
    expect(sameCurrency(A, B)).toBe(false);
  });

  // Native ETH is the zero address in a v4 key, and it is a currency like any other.
  it("treats the native zero address as a currency", () => {
    expect(sameCurrency(ZERO, ZERO)).toBe(true);
    expect(sameCurrency(ZERO, A)).toBe(false);
  });
});

describe("slotOf", () => {
  it("answers which side a currency sits on", () => {
    expect(slotOf(key(A, B), A)).toBe(0);
    expect(slotOf(key(A, B), B)).toBe(1);
  });

  it("answers undefined — not a slot — for a currency the pool does not trade", () => {
    expect(slotOf(key(A, B), C)).toBeUndefined();
  });
});

describe("sharesCurrency", () => {
  it("is true for the same pair at a different fee", () => {
    expect(sharesCurrency(key(A, B), { ...key(A, B), fee: 3000 })).toBe(true);
  });

  it("is true when the shared currency changes slot", () => {
    expect(sharesCurrency(key(A, B), key(B, C))).toBe(true);
  });

  it("is false for two pools with nothing in common", () => {
    expect(sharesCurrency(key(A, B), key(C, ZERO))).toBe(false);
  });
});
