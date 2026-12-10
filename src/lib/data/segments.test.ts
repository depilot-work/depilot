import { describe, expect, it } from "vitest";
import { buildSegments, exitIlUsd, segmentIlNow, type LiquidityChange } from "./segments";

// Manager 8453/0x2960…b7bc, position 0x6e7e… (ETH/USDC 2%) — task_289. Liquidity, ticks and prices are
// the chain's: allocate 28.11 (after its own pre-swap), the executor's narrowing 09.12 (no swap, so the
// price before the transaction), and the position as the lens reported it on 10.12.
const at = (block: bigint, order: number, tickLower: number, tickUpper: number, liquidityDelta: bigint, sqrtPriceX96: bigint): LiquidityChange => ({
  block,
  order,
  tx: `0x${block.toString(16).padStart(64, "0")}`,
  salt: "0x6e7e208e439c5f67dfcdb4c56afd7e709752fb50e6cf35184b9f63ee37f27af0",
  poolId: "0x23daa22d82b17ba6204d6230506ad2a9d756cfaba4d7b4758237905e67afa370",
  tickLower,
  tickUpper,
  liquidityDelta,
  sqrtPriceX96,
});
const OPEN = at(63354489n, 1, -204400, -197200, 841366391264n, 3235682213014139589016383n);
const OUT = at(68094951n, 1, -204400, -197200, -841366391264n, 2997216784498246235472992n);
const IN = at(68094951n, 2, -204400, -202800, 937585610653n, 2997216784498246235472992n);

describe("buildSegments", () => {
  it("closes the first range at the recenter and measures the new one from what went into it", () => {
    const [first, second] = buildSegments([IN, OPEN, OUT]); // order of input does not matter
    expect(first.closed).toBe(true);
    expect(first.in0).toBe(4498210225415075n); // the oracle's entryAmount0, to the wei
    expect(first.exits).toHaveLength(1);
    expect(first.exits[0].fraction).toBe(1);
    expect(Number(first.exits[0].out0) / 1e18).toBeCloseTo(0.006137, 6);
    expect(Number(first.exits[0].out1) / 1e6).toBeCloseTo(1.1588, 4);
    // −$0.19: the stretch in the wide range trailed holding its basket by that much at the exit's price
    expect(exitIlUsd(first.exits[0], 18, 6, 1)).toBeCloseTo(-0.187, 3);

    expect(second.closed).toBe(false);
    expect(second.basis0).toBe(1040988415071503n);
    expect(second.basis1).toBe(1291313n);
  });

  it("puts the card's IL at −0.6%, where measuring against the opening basket said −73%", () => {
    const [, second] = buildSegments([OPEN, OUT, IN]);
    const now = { amount0: 501574859846063n, amount1: 2080456n };
    const il = segmentIlNow(second, now, 18, 6, 1495.51, 1)!;
    expect(il.pct).toBeCloseTo(-0.0062, 3);
    const opening = segmentIlNow({ basis0: 4498210225415075n, basis1: 3691185n }, now, 18, 6, 1495.51, 1)!;
    expect(opening.pct).toBeCloseTo(-0.729, 2);
  });

  it("grows the basis on an add at the same range and takes a share of it on a partial exit", () => {
    const add = at(70000000n, 1, -204400, -202800, 937585610653n, 2997216784498246235472992n);
    const half = at(70000001n, 1, -204400, -202800, -937585610653n, 2997216784498246235472992n);
    const [, second] = buildSegments([OPEN, OUT, IN, add, half]);
    expect(second.liquidity).toBe(937585610653n);
    expect(second.exits[0].fraction).toBe(0.5);
    expect(second.basis0).toBe(1040988415071503n);
    expect(second.closed).toBe(false);
    // no price move between the add and the exit: nothing realised
    expect(Math.abs(exitIlUsd(second.exits[0], 18, 6, 1)!)).toBeLessThan(1e-6);
  });

  it("skips a removal it has no basis for instead of inventing one", () => {
    const segs = buildSegments([OUT, IN]);
    expect(segs).toHaveLength(1);
    expect(segs[0].tickUpper).toBe(-202800);
  });
});
