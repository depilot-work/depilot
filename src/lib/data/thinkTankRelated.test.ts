import { describe, expect, it } from "vitest";
import fixture from "./__fixtures__/think-tank-shelf.json";
import { parseShelf, pickRelated, type ShelfStrategy } from "./thinkTank";

// task_306: the "Related strategies" block on /strategies/<slug>.

const base = (() => {
  const r = parseShelf(fixture);
  if (!r.ok) throw new Error(r.error);
  return r.shelf.strategies[0];
})();

const s = (id: string, pair: string, chain_id: number, over: Partial<ShelfStrategy> = {}): ShelfStrategy => ({
  ...base,
  id,
  pair,
  chain_id,
  ...over,
});

describe("pickRelated", () => {
  const me = s("me", "ETH/USDC", 8453);

  it("puts the same pair first, then the same network, and never the strategy itself", () => {
    const xs = [
      s("other", "WBTC/USDC", 42161),
      s("chain", "cbBTC/USDC", 8453),
      me,
      s("pair-elsewhere", "ETH/USDC", 42161),
      s("pair-here", "eth/usdc", 8453),
    ];
    expect(pickRelated(me, xs).map((x) => x.id)).toEqual(["pair-here", "pair-elsewhere", "chain"]);
    expect(pickRelated(me, xs, 2).map((x) => x.id)).toEqual(["pair-here", "pair-elsewhere"]);
  });

  it("skips archived strategies and fills from the rest when nothing else matches", () => {
    const archived = s("gone", "ETH/USDC", 8453, { archived: { at: null, reason: null, detail: null } });
    const xs = [me, archived, s("a", "WBTC/USDC", 1), s("b", "UNI/ETH", 130)];
    const ids = pickRelated(me, xs).map((x) => x.id);
    expect(ids).not.toContain("gone");
    expect(ids).not.toContain("me");
    expect(ids.sort()).toEqual(["a", "b"]);
  });

  it("is empty when the shelf holds only the strategy itself", () => {
    expect(pickRelated(me, [me])).toEqual([]);
    expect(pickRelated(me, [me, s("x", "ETH/USDC", 8453)], 0)).toEqual([]);
  });
});
