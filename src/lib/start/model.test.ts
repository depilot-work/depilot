import { describe, expect, it } from "vitest";
import { parseProfile } from "@/lib/data/thinkTank";
import { cleanAnswers, matchStrategies, nextQuestion, parseStartHash, startHash, type StartItem } from "./model";
import type { StrategyProfile } from "./vocab";

const item = (id: string, profile: StrategyProfile, bt: Partial<StartItem["backtest"]> = {}): StartItem => ({
  id,
  slug: id,
  title: id,
  pair: "ETH/USDC",
  chainId: 8453,
  stage: "paper",
  early: false,
  feeAprPct: null,
  backtest: { returnPct: 1, hodlPct: 0, beatsHodlShare: 0.5, worstDrawdownPct: 2, horizon: "30d", ...bt },
  operatorActs: false,
  profile,
});

const P = (over: Partial<StrategyProfile>): StrategyProfile => ({
  risk: "balanced",
  objective: ["cash_flow"],
  accumulates: null,
  entry_assets: ["ETH", "stable"],
  why: "w",
  ...over,
});

const SHELF = [
  item("eth-fees-bal", P({})),
  item("eth-fees-bal-better", P({}), { beatsHodlShare: 0.9 }),
  item("eth-fees-cons", P({ risk: "conservative" })),
  item("btc-fees-aggr", P({ risk: "aggressive", entry_assets: ["BTC", "stable"], objective: ["usd_return"] })),
  item("eth-accum", P({ objective: ["accumulate"], accumulates: "ETH", entry_assets: ["stable"] })),
];

describe("matchStrategies", () => {
  it("returns exact fits, the better backtest first", () => {
    const m = matchStrategies(SHELF, { risk: "balanced", goal: "cash_flow", asset: "ETH" });
    expect(m.map((x) => x.strategy.id)).toEqual(["eth-fees-bal-better", "eth-fees-bal"]);
    expect(m.every((x) => x.exact)).toBe(true);
  });

  it("falls back to one risk step away, marked, never to another goal", () => {
    const m = matchStrategies(SHELF, { risk: "aggressive", goal: "cash_flow", asset: "ETH" });
    expect(m.map((x) => x.strategy.id)).toEqual(["eth-fees-bal-better", "eth-fees-bal"]);
    expect(m[0]).toMatchObject({ exact: false, differs: ["risk"] });
    expect(matchStrategies(SHELF, { risk: "balanced", goal: "usd_return", asset: "ETH" })).toEqual([]);
  });

  it("accumulating ETH from stablecoins finds the accumulator; from ETH it needs one that takes ETH in", () => {
    expect(matchStrategies(SHELF, { risk: "balanced", goal: "accumulate", asset: "stable" }).map((x) => x.strategy.id)).toEqual(["eth-accum"]);
    expect(matchStrategies(SHELF, { risk: "balanced", goal: "accumulate", asset: "ETH" })[0]).toMatchObject({ exact: false, differs: ["asset"] });
  });

  it("who runs it never filters", () => {
    expect(matchStrategies(SHELF, { who: "local_agent", risk: "conservative", goal: "cash_flow", asset: "ETH" })[0].strategy.id).toBe("eth-fees-cons");
  });
});

describe("answers in the link", () => {
  it("round-trips and drops unknown values", () => {
    const a = { who: "self", risk: "balanced", goal: "accumulate", asset: "ETH" } as const;
    expect(parseStartHash(startHash(a))).toEqual(a);
    expect(parseStartHash("#start?risk=yolo&asset=BTC&x=1")).toEqual({ asset: "BTC" });
    expect(parseStartHash("#start")).toEqual({});
    expect(parseStartHash("#how-it-works")).toBeNull();
  });

  it("cleanAnswers keeps only the wizard's values", () => {
    expect(cleanAnswers({ who: "self", risk: "<b>", goal: 3, asset: "stable" })).toEqual({ who: "self", asset: "stable" });
  });

  it("nextQuestion walks the order", () => {
    expect(nextQuestion({})).toBe("who");
    expect(nextQuestion({ who: "self", goal: "cash_flow" })).toBe("risk");
    expect(nextQuestion({ who: "self", risk: "balanced", goal: "cash_flow", asset: "ETH" })).toBeNull();
  });
});

describe("parseProfile", () => {
  it("takes a whole profile and refuses half of one", () => {
    expect(parseProfile({ risk: "balanced", objective: ["cash_flow", "nope"], entry_assets: ["ETH"], why: "x" })).toEqual({
      risk: "balanced",
      objective: ["cash_flow"],
      accumulates: null,
      entry_assets: ["ETH"],
      why: "x",
    });
    expect(parseProfile({ risk: "wild", objective: ["cash_flow"], entry_assets: ["ETH"], why: "x" })).toBeNull();
    expect(parseProfile({ risk: "balanced", objective: ["accumulate"], entry_assets: ["stable"], why: "x" })).toBeNull();
    expect(parseProfile(undefined)).toBeNull();
  });
});
