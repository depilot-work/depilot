import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import { splitIdleAcrossRows, type BudgetRow, type BudgetToken } from "@/lib/planner/idleBudget";

const ETH = "0x0000000000000000000000000000000000000000" as Address;
const USDC = "0xaf88d065e77c8cc2239327c5edb3a432268e5831" as Address;
const WBTC = "0x2f2a2543b76a4166549f7aab2e75bef0aefc5b0f" as Address;

// Round numbers so a slice's USD value is readable: 1 ETH = $1000, 1 WBTC = $1000, USDC = $1.
const tokens: Record<string, BudgetToken> = {
  [ETH]: { decimals: 18, price: 1000 },
  [USDC]: { decimals: 6, price: 1 },
  [WBTC]: { decimals: 8, price: 1000 },
};

const idle = {
  [ETH]: 1_000_000_000_000_000_000n, // 1 ETH  = $1000
  [USDC]: 900_000_000n, // 900 USDC = $900
  [WBTC]: 30_000_000n, // 0.3 WBTC = $300
};

const rows: BudgetRow[] = [
  { rowId: "eth-a", c0: ETH, c1: USDC },
  { rowId: "eth-b", c0: ETH, c1: USDC },
  { rowId: "btc-a", c0: WBTC, c1: USDC },
];

const split = (amounts: Record<string, string>) => splitIdleAcrossRows({ rows, amounts, idle, tokens });
const usd = (units: bigint, token: Address) =>
  (Number(units) / 10 ** tokens[token].decimals) * (tokens[token].price ?? 0);

describe("splitIdleAcrossRows", () => {
  it("gives a lone row exactly what it deploys, from the scarce side first", () => {
    // $400 wanted, $1000 of ETH available: the ETH bucket alone covers it, USDC is untouched.
    const b = split({ "eth-a": "400" });
    expect(usd(b["eth-a"].idle0, ETH) + usd(b["eth-a"].idle1, USDC)).toBeCloseTo(400, 4);
  });

  it("caps a row at its own figure instead of handing it the whole balance", () => {
    const b = split({ "eth-a": "400" });
    expect(b["eth-a"].idle0).toBeLessThan(idle[ETH]);
  });

  it("splits a contended token so both rows still add up to their own figures", () => {
    // ETH ($1000) is short of the $1600 the two rows want; USDC ($900) makes up the difference.
    const b = split({ "eth-a": "400", "eth-b": "1200" });
    expect(usd(b["eth-a"].idle0, ETH) + usd(b["eth-a"].idle1, USDC)).toBeCloseTo(400, 4);
    expect(usd(b["eth-b"].idle0, ETH) + usd(b["eth-b"].idle1, USDC)).toBeCloseTo(1200, 4);
    expect(b["eth-a"].idle0 + b["eth-b"].idle0).toBeLessThanOrEqual(idle[ETH]);
    expect(b["eth-a"].idle1 + b["eth-b"].idle1).toBeLessThanOrEqual(idle[USDC]);
  });

  it("drains the scarcest bucket first so the abundant one can top every row up", () => {
    // The regression this ordering exists for: USDC-first leaves each row short of its own figure,
    // its pre-swap capped, and the leg minting under minLiquidity.
    const b = split({ "eth-a": "400", "eth-b": "1200", "btc-a": "500" });
    for (const [id, want] of [
      ["eth-a", 400],
      ["eth-b", 1200],
      ["btc-a", 500],
    ] as const) {
      const pair = rows.find((r) => r.rowId === id)!;
      expect(usd(b[id].idle0, pair.c0) + usd(b[id].idle1, pair.c1)).toBeCloseTo(want, 4);
    }
  });

  it("never hands out more of a token than there is", () => {
    const b = split({ "eth-a": "400", "eth-b": "1200", "btc-a": "500" });
    expect(b["eth-a"].idle0 + b["eth-b"].idle0).toBeLessThanOrEqual(idle[ETH]);
    expect(b["btc-a"].idle0).toBeLessThanOrEqual(idle[WBTC]);
    expect(b["eth-a"].idle1 + b["eth-b"].idle1 + b["btc-a"].idle1).toBeLessThanOrEqual(idle[USDC]);
  });

  it("comes up short — rather than lying — when the batch wants more than the manager holds", () => {
    // Total idle is $2200; asking for $5000 must leave the rows under-funded so the guard can fire.
    const b = split({ "eth-a": "5000" });
    expect(usd(b["eth-a"].idle0, ETH) + usd(b["eth-a"].idle1, USDC)).toBeCloseTo(1900, 4);
  });

  it("offers an empty row the residual, not a share", () => {
    const b = split({ "eth-a": "1900" }); // takes all the ETH and all the USDC
    expect(b["eth-b"].idle0).toBe(0n);
    expect(b["eth-b"].idle1).toBe(0n);
    expect(b["btc-a"].idle0).toBe(idle[WBTC]); // WBTC untouched by the ETH row
    expect(b["btc-a"].idle1).toBe(0n);
  });

  it("offers every row the full balance while nothing is filled", () => {
    const b = split({});
    expect(b["eth-a"].idle0).toBe(idle[ETH]);
    expect(b["eth-a"].idle1).toBe(idle[USDC]);
    expect(b["eth-b"].idle0).toBe(idle[ETH]);
    expect(b["btc-a"].idle0).toBe(idle[WBTC]);
  });

  it("ignores blank and malformed amounts", () => {
    const b = split({ "eth-a": "", "eth-b": "abc", "btc-a": "100" });
    expect(b["eth-a"].idle0).toBe(idle[ETH]);
    expect(b["eth-a"].idle1).toBe(idle[USDC] - b["btc-a"].idle1);
    expect(usd(b["btc-a"].idle0, WBTC) + usd(b["btc-a"].idle1, USDC)).toBeCloseTo(100, 4);
  });

  // The greedy this replaced strands a bucket here: it splits the shared USDC 60/40 before noticing
  // that the WBTC row had an exclusive bucket big enough to cover its own share, leaving the ETH row
  // at $90 of its $100 figure while $10 of WBTC sat unused — and the batch blocked on "exceeds idle".
  it("does not strand an exclusive bucket while another row goes short", () => {
    const b = split({ "eth-a": "100", "btc-a": "150" });
    expect(usd(b["eth-a"].idle0, ETH) + usd(b["eth-a"].idle1, USDC)).toBeCloseTo(100, 4);
    expect(usd(b["btc-a"].idle0, WBTC) + usd(b["btc-a"].idle1, USDC)).toBeCloseTo(150, 4);
  });

  it("MAX offers the slice plus what nobody claimed, never the figure already typed", () => {
    const b = split({ "eth-a": "400" });
    // Sizing stays at the $400 slice…
    expect(usd(b["eth-a"].idle0, ETH) + usd(b["eth-a"].idle1, USDC)).toBeCloseTo(400, 4);
    // …while MAX still offers the whole $1900 of the pair, since no other row has claimed any of it.
    expect(usd(b["eth-a"].max0, ETH) + usd(b["eth-a"].max1, USDC)).toBeCloseTo(1900, 4);
  });

  it("MAX shrinks by exactly what a sibling row has taken", () => {
    const b = split({ "eth-a": "400", "eth-b": "600" });
    expect(usd(b["eth-a"].max0, ETH) + usd(b["eth-a"].max1, USDC)).toBeCloseTo(1900 - 600, 4);
  });

  it("hands out nothing for a token with no price rather than guessing", () => {
    const b = splitIdleAcrossRows({
      rows,
      amounts: { "eth-a": "400" },
      idle,
      tokens: { ...tokens, [ETH]: { decimals: 18 } },
    });
    expect(b["eth-a"].idle0).toBe(0n);
    expect(usd(b["eth-a"].idle1, USDC)).toBeCloseTo(400, 4);
  });
});
