import { describe, expect, it } from "vitest";
import { GAS_CEILING } from "./chains.js";
import { fakeChain } from "./fixtures.js";
import { costOf, errText, estimateCost, ethUsd, GasTooHigh, priceUsdcAtomic } from "./price.js";

const FROM = "0x1111111111111111111111111111111111111111" as const;
const TO = "0x8A56c6be755aC385395E96234b553DB1B9B06bEa" as const;

describe("relayer price (task_249)", () => {
  it("cost = gas × 1.2 × maxFee + L1 fee", () => {
    expect(costOf(1_000_000n, 10n, 0n)).toBe(12_000_000n);
    expect(costOf(1_000_000n, 10n, 5n)).toBe(12_000_005n);
  });

  it("estimateCost carries the L1 fee, caps the limit at the ceiling and refuses above it", async () => {
    const c = fakeChain({ gas: 1_000_000n, l1: 123n });
    const e = await estimateCost(c, 8453, FROM, TO, "0x");
    expect(e.gasLimit).toBe(1_200_000n);
    expect(e.l1Fee).toBe(123n);
    expect(e.costWei).toBe((1_000_000n * 12n * c.fees.maxFeePerGas) / 10n + 123n);
    c.gas = GAS_CEILING[8453] - 1n;
    expect((await estimateCost(c, 8453, FROM, TO, "0x")).gasLimit).toBe(GAS_CEILING[8453]);
    c.gas = GAS_CEILING[8453] + 1n;
    await expect(estimateCost(c, 8453, FROM, TO, "0x")).rejects.toBeInstanceOf(GasTooHigh);
  });

  it("price: × 1.5, rounded up to the cent, never below $0.10", () => {
    // 0.00002 ETH at $3000 = $0.06 → ×1.5 = $0.09 → the minimum
    expect(priceUsdcAtomic(20_000_000_000_000n, 3000)).toBe(100_000n);
    // 0.0001 ETH at $3000 = $0.30 → $0.45
    expect(priceUsdcAtomic(100_000_000_000_000n, 3000)).toBe(450_000n);
    // $0.4501 → $0.46 (up, not to nearest)
    expect(priceUsdcAtomic(100_022_222_222_222n, 3000)).toBe(460_000n);
    expect(priceUsdcAtomic(0n, 3000)).toBe(100_000n);
    expect(priceUsdcAtomic(100_000_000_000_000n, 3000, 1.5, 0.5)).toBe(500_000n);
    expect(() => priceUsdcAtomic(1n, 0)).toThrow(/no ETH\/USD/);
  });

  it("ETH/USD: the chain's Chainlink feed when fresh; stale → insight's price; nothing → no quote", async () => {
    const now = 1_800_000_000;
    const c = fakeChain({ feed: { answer: 3456_78000000n, updatedAt: now - 60 } });
    expect(await ethUsd(c, 42161, now)).toMatchObject({ usd: 3456.78, source: "chainlink" });
    c.feed.updatedAt = now - 2656; // Arbitrum heartbeat 2655 s
    expect(await ethUsd(c, 42161, now, async () => 3400)).toMatchObject({ usd: 3400, source: "insight" });
    await expect(ethUsd(c, 42161, now, async () => undefined)).rejects.toThrow(/no fresh ETH\/USD/);
    // Unichain's feed is on a 24 h heartbeat
    c.feed.updatedAt = now - 80_000;
    expect((await ethUsd(c, 130, now)).source).toBe("chainlink");
    c.feed = { answer: 0n, updatedAt: now };
    await expect(ethUsd(c, 8453, now)).rejects.toThrow();
  });

  it("errors never carry an RPC URL", () => {
    expect(errText(new Error("HTTP request failed.\nURL: https://arb-mainnet.g.alchemy.com/v2/abcdefSECRET\nRequest body: {}"))).not.toMatch(/alchemy|SECRET/);
  });
});
