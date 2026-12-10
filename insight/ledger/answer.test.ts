import { describe, expect, it } from "vitest";
import { ledgerAnswer } from "./answer";
import type { ChainLedger } from "./scanner";

const M = "0x2960102e088f56860295f0807d1f025dc7adb7bc";
const SALT = "0x6e7e208e439c5f67dfcdb4c56afd7e709752fb50e6cf35184b9f63ee37f27af0";
const POOL = "0x23daa22d82b17ba6204d6230506ad2a9d756cfaba4d7b4758237905e67afa370";
const change = (block: number, order: number, tl: number, tu: number, dL: string, p: string) => ({
  block: String(block), order, tx: `0x${block.toString(16).padStart(64, "0")}` as const, salt: SALT, poolId: POOL, tickLower: tl, tickUpper: tu, liquidityDelta: dL, sqrtPriceX96: p,
});
const ledger = (): ChainLedger => ({
  version: 1,
  chainId: 8453,
  cursor: "68455151",
  managers: [M],
  changes: {
    [M]: [
      change(63354489, 1, -204400, -197200, "841366391264", "3235682213014139589016383"),
      change(68094951, 1, -204400, -197200, "-841366391264", "2997216784498246235472992"),
      change(68094951, 2, -204400, -202800, "937585610653", "2997216784498246235472992"),
    ],
  },
  flows: {
    [M]: [
      { block: "63351504", tx: "0x01", kind: "deposit", currency: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", amount: "10000000" },
      { block: "63351681", tx: "0x02", kind: "deposit", currency: "0x0000000000000000000000000000000000000000", amount: "7000000000000000" },
    ],
  },
});
const live = [{ salt: SALT as `0x${string}`, tickLower: -204400, tickUpper: -202800, liquidity: 937585610653n }];

describe("ledgerAnswer", () => {
  it("answers complete when the changes add up to the contract's liquidity and range", () => {
    const a = ledgerAnswer(ledger(), M, live, 68455160n, 100n);
    expect(a.status).toBe("complete");
    expect(a.positions[0].segments).toHaveLength(2);
    expect(a.flows["0x833589fcd6edb6e08f4c7c32d4f71b54bda02913"].deposited).toBe(10000000n);
  });

  it("withholds the segments of a position whose liquidity the ledger cannot explain", () => {
    const a = ledgerAnswer(ledger(), M, [{ ...live[0], liquidity: 1n }], 68455160n, 100n);
    expect(a.status).toBe("incomplete");
    expect(a.positions[0].segments).toEqual([]);
    expect(a.mismatches[0].reason).toMatch(/liquidity/);
  });

  it("says scanning while the ledger is behind the head or has not seen the manager", () => {
    expect(ledgerAnswer(ledger(), M, live, 69000000n, 100n).status).toBe("scanning");
    expect(ledgerAnswer({ ...ledger(), managers: [] }, M, live, 68455160n, 100n).status).toBe("scanning");
  });
});
