import { describe, expect, it } from "vitest";
import fixture from "@/lib/data/__fixtures__/think-tank-shelf.json";
import { parseShelf, type PaperResult, type ShelfStrategy } from "@/lib/data/thinkTank";
import {
  RANGE_BAND,
  chainName,
  facets,
  feeLabel,
  pct,
  rangeBar,
  rangePrice,
  signedPct,
  stageLabel,
  stageName,
  strategyAnchor,
} from "./strategyView";

const shelf = (() => {
  const r = parseShelf(fixture);
  if (!r.ok) throw new Error(r.error);
  return r.shelf;
})();
const arb = shelf.strategies.find((s) => s.chain_id === 42161)!;
const withStage = (stage: Partial<ShelfStrategy["stage"]>): ShelfStrategy => ({ ...arb, stage: { ...arb.stage, ...stage } });

describe("labels", () => {
  it("counts paper days as the factory's dashboard does", () => {
    expect(stageLabel(arb)).toBe("Paper · day 7 of 30");
    expect(stageLabel(withStage({ days: 0.3 }))).toBe("Paper · day 1 of 30");
    expect(stageLabel(withStage({ days: 31.2 }))).toBe("Paper · day 30 of 30");
    expect(stageLabel(withStage({ name: "small", days: 3, horizon_days: null }))).toBe("Small capital · day 3");
    expect(stageName("canary")).toBe("Canary");
  });

  it("names chains and fees", () => {
    expect(chainName(42161)).toBe("Arbitrum");
    expect(chainName(10)).toBe("Chain 10");
    expect(feeLabel(500)).toBe("0.05%");
    expect(feeLabel(3000)).toBe("0.3%");
    expect(feeLabel(8)).toBe("0.0008%");
    expect(feeLabel(null)).toBe("");
  });

  it("prints signed percents with a real minus and no negative zero", () => {
    expect(signedPct(1.72)).toBe("+1.72%");
    expect(signedPct(-0.36)).toBe("−0.36%");
    expect(signedPct(-0.001)).toBe("0.00%");
    expect(signedPct(null)).toBe("—");
    expect(pct(29.2)).toBe("29.2%");
    expect(pct(undefined)).toBe("—");
  });

  it("prints range prices at a useful precision", () => {
    expect(rangePrice(2327.88)).toBe("2,328");
    expect(rangePrice(1.00042)).toBe("1.00");
    expect(rangePrice(0.00000988)).toBe("0.00000988");
    expect(rangePrice(null)).toBe("—");
  });

  it("makes a DOM-safe anchor", () => {
    expect(strategyAnchor(arb.id)).toBe("think-tank-eth-usdc-fee500-wide-recenter--eth-usdc-fee-500-ts-10");
  });
});

describe("rangeBar", () => {
  const paper = arb.paper!;

  it("puts an in-range price inside the band", () => {
    const bar = rangeBar(paper)!;
    expect(bar.inRange).toBe(true);
    expect(bar.at).toBeGreaterThan(RANGE_BAND.from);
    expect(bar.at).toBeLessThan(RANGE_BAND.to);
  });

  it("puts the bounds on the band's edges", () => {
    expect(rangeBar({ ...paper, price: paper.price_lower })!.at).toBeCloseTo(RANGE_BAND.from);
    expect(rangeBar({ ...paper, price: paper.price_upper })!.at).toBeCloseTo(RANGE_BAND.to);
  });

  it("shows an out-of-range price beside the band, clamped to the bar", () => {
    const base = shelf.strategies.find((s) => s.paper?.in_range === false)!.paper!;
    const bar = rangeBar(base)!;
    expect(bar.inRange).toBe(false);
    expect(bar.at).toBeGreaterThan(RANGE_BAND.to);
    expect(rangeBar({ ...paper, price: 1e9, in_range: null })).toMatchObject({ at: 1, inRange: false });
  });

  it("draws nothing without a usable range", () => {
    expect(rangeBar(null)).toBeNull();
    expect(rangeBar({ ...paper, price: null } as PaperResult)).toBeNull();
    expect(rangeBar({ ...paper, price_lower: 10, price_upper: 10 })).toBeNull();
  });
});

describe("facets", () => {
  it("offers only what the shelf has, in a stable order", () => {
    expect(facets(shelf.strategies)).toEqual({ chains: [42161, 8453, 1, 130], types: ["volatile"], stages: ["paper"] });
    expect(facets([withStage({ name: "full" }), withStage({ name: "zeta" }), arb]).stages).toEqual(["paper", "full", "zeta"]);
  });
});
