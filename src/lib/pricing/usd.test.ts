import { describe, it, expect } from "vitest";
import { valueUsd, chainlinkPriceUsd, poolTokenUsd, resolvePriceUsd } from "./usd";

describe("valueUsd", () => {
  it("scales a raw amount by decimals and price", () => {
    expect(valueUsd(1_000_000n, 6, 1)).toBe(1); // 1 USDC @ $1
    expect(valueUsd(1_000_000_000n, 6, 1)).toBe(1000);
    expect(valueUsd(5n * 10n ** 17n, 18, 2000)).toBe(1000); // 0.5 ETH @ $2000
  });
});

describe("chainlinkPriceUsd", () => {
  const base = { feedDecimals: 8, heartbeat: 3600, nowSec: 100_000n };
  it("returns USD for a fresh positive answer", () => {
    expect(chainlinkPriceUsd({ ...base, answer: 2000_0000_0000n, updatedAt: 100_000n })).toBe(2000); // 2000e8
  });
  it("accepts the heartbeat boundary (age == heartbeat)", () => {
    expect(chainlinkPriceUsd({ ...base, answer: 1_0000_0000n, updatedAt: 100_000n - 3600n })).toBe(1);
  });
  it("rejects a stale answer (age > heartbeat)", () => {
    expect(chainlinkPriceUsd({ ...base, answer: 1_0000_0000n, updatedAt: 100_000n - 3601n })).toBeUndefined();
  });
  it("rejects a non-positive answer", () => {
    expect(chainlinkPriceUsd({ ...base, answer: 0n, updatedAt: 100_000n })).toBeUndefined();
    expect(chainlinkPriceUsd({ ...base, answer: -1n, updatedAt: 100_000n })).toBeUndefined();
  });
  it("rejects a zero or future timestamp (guards underflow)", () => {
    expect(chainlinkPriceUsd({ ...base, answer: 1_0000_0000n, updatedAt: 0n })).toBeUndefined();
    expect(chainlinkPriceUsd({ ...base, answer: 1_0000_0000n, updatedAt: 100_001n })).toBeUndefined();
  });
  it("honours the feed's decimals", () => {
    expect(chainlinkPriceUsd({ answer: 3000n * 10n ** 18n, feedDecimals: 18, heartbeat: 86400, nowSec: 100_000n, updatedAt: 100_000n })).toBe(3000);
  });
});

describe("poolTokenUsd", () => {
  const Q96 = 1n << 96n;
  it("1:1 pool, equal decimals → token equals the anchor", () => {
    expect(poolTokenUsd({ sqrtPriceX96: Q96, tokenIsCurrency0: true, dec0: 6, dec1: 6, otherUsd: 1 })).toBeCloseTo(1);
    expect(poolTokenUsd({ sqrtPriceX96: Q96, tokenIsCurrency0: false, dec0: 6, dec1: 6, otherUsd: 1 })).toBeCloseTo(1);
  });
  it("price 4 (sqrtP=2·Q96): c0 worth 4× the c1 anchor; c1 worth 1/4 the c0 anchor", () => {
    expect(poolTokenUsd({ sqrtPriceX96: 2n * Q96, tokenIsCurrency0: true, dec0: 6, dec1: 6, otherUsd: 1 })).toBeCloseTo(4);
    expect(poolTokenUsd({ sqrtPriceX96: 2n * Q96, tokenIsCurrency0: false, dec0: 6, dec1: 6, otherUsd: 1 })).toBeCloseTo(0.25);
  });
  it("adjusts for cross decimals (WBTC 8 / USDC 6 near $64k)", () => {
    // Anchor USDC (currency1, $1); price WBTC (currency0, 8dp). A ~$64k WBTC pool sits at a small raw
    // ratio; just assert the anchor round-trips a chosen price back out.
    const target = 64000;
    // choose sqrtP so priceC1PerC0 (human, = c0->c1) equals target when otherUsd=1: token0 usd = price·1
    const priceHuman = target;
    const raw = priceHuman * 10 ** (6 - 8); // undo the 10^(dec0-dec1) factor to get the raw ratio
    const sqrtP = BigInt(Math.round(Math.sqrt(raw) * 2 ** 96));
    expect(poolTokenUsd({ sqrtPriceX96: sqrtP, tokenIsCurrency0: true, dec0: 8, dec1: 6, otherUsd: 1 })).toBeCloseTo(target, -1);
  });
  it("returns undefined without a live price or a positive anchor", () => {
    expect(poolTokenUsd({ sqrtPriceX96: 0n, tokenIsCurrency0: true, dec0: 6, dec1: 6, otherUsd: 1 })).toBeUndefined();
    expect(poolTokenUsd({ sqrtPriceX96: Q96, tokenIsCurrency0: true, dec0: 6, dec1: 6, otherUsd: 0 })).toBeUndefined();
  });
});

describe("resolvePriceUsd", () => {
  it("returns the first positive, finite source", () => {
    expect(resolvePriceUsd(undefined, 2, 3)).toBe(2);
    expect(resolvePriceUsd(undefined, undefined, 5)).toBe(5);
  });
  it("skips undefined, zero, negative, and non-finite", () => {
    expect(resolvePriceUsd(undefined, 0, -1, Number.NaN, 7)).toBe(7);
    expect(resolvePriceUsd(undefined, 0)).toBeUndefined();
  });
});
