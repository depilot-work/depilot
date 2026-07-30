import { describe, expect, it } from "vitest";
import { parseUnits } from "viem";
import { impermanentLoss, impermanentLossDetail } from "@/lib/data/positionHistory";

describe("impermanentLoss", () => {
  it("returns 0 when the position still holds the entry basket at unchanged prices", () => {
    const il = impermanentLoss({
      entry0: parseUnits("1000", 6),
      entry1: parseUnits("1", 18),
      now0: parseUnits("1000", 6),
      now1: parseUnits("1", 18),
      dec0: 6,
      dec1: 18,
      price0: 1,
      price1: 3000,
    });
    expect(il).toBeCloseTo(0, 6);
  });

  it("is negative when the LP value trails holding the deposited tokens", () => {
    // Entry: 1000 USDC + 1 WETH. Now (after price move) LP rebalanced to more USDC, less WETH.
    const il = impermanentLoss({
      entry0: parseUnits("1000", 6),
      entry1: parseUnits("1", 18),
      now0: parseUnits("1200", 6),
      now1: parseUnits("0.9", 18),
      dec0: 6,
      dec1: 18,
      price0: 1,
      price1: 3000, // WETH pumped, LP holds less of it than HODL
    });
    // HODL now = 1000 + 3000 = 4000; LP now = 1200 + 2700 = 3900 → −2.5%.
    expect(il).toBeCloseTo(3900 / 4000 - 1, 6);
    expect(il! < 0).toBe(true);
  });

  it("is undefined without both prices", () => {
    expect(
      impermanentLoss({ entry0: 1n, entry1: 1n, now0: 1n, now1: 1n, dec0: 6, dec1: 18, price0: 1, price1: undefined }),
    ).toBeUndefined();
  });

  it("is undefined when the entry basket has no value", () => {
    expect(
      impermanentLoss({ entry0: 0n, entry1: 0n, now0: 1n, now1: 1n, dec0: 6, dec1: 18, price0: 1, price1: 3000 }),
    ).toBeUndefined();
  });
});

describe("impermanentLossDetail — the dollar sides the ratio is made of", () => {
  // Entry 1000 USDC + 1 WETH; now 1200 USDC + 0.9 WETH at $1 / $3000.
  const args = {
    entry0: parseUnits("1000", 6),
    entry1: parseUnits("1", 18),
    now0: parseUnits("1200", 6),
    now1: parseUnits("0.9", 18),
    dec0: 6,
    dec1: 18,
    price0: 1,
    price1: 3000,
  };

  it("reports both sides and their signed difference", () => {
    const d = impermanentLossDetail(args)!;
    expect(d.hodlUsd).toBeCloseTo(4000, 6);
    expect(d.lpUsd).toBeCloseTo(3900, 6);
    expect(d.deltaUsd).toBeCloseTo(-100, 6);
    expect(d.pct).toBeCloseTo(3900 / 4000 - 1, 10);
  });

  it("keeps deltaUsd and pct consistent with each other", () => {
    const d = impermanentLossDetail(args)!;
    expect(d.deltaUsd / d.hodlUsd).toBeCloseTo(d.pct, 10);
  });

  it("is positive when divergence helped", () => {
    const d = impermanentLossDetail({ ...args, now0: parseUnits("1500", 6) })!;
    expect(d.deltaUsd).toBeGreaterThan(0);
    expect(d.pct).toBeGreaterThan(0);
  });

  // Delegation must be behaviour-preserving: the ratio path is what the card already renders.
  it("agrees with impermanentLoss on every guard and value", () => {
    const cases = [
      args,
      { ...args, price1: undefined },
      { ...args, price0: undefined },
      { ...args, entry0: 0n, entry1: 0n },
      { ...args, now0: 0n, now1: 0n },
    ];
    for (const c of cases) expect(impermanentLoss(c)).toBe(impermanentLossDetail(c)?.pct);
  });

  it("refuses on the same conditions as the ratio", () => {
    expect(impermanentLossDetail({ ...args, price1: undefined })).toBeUndefined();
    expect(impermanentLossDetail({ ...args, entry0: 0n, entry1: 0n })).toBeUndefined();
  });
});
