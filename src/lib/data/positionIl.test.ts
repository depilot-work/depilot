import { describe, expect, it } from "vitest";
import { positionIl } from "./positionIl";
import { buildSegments, type LiquidityChange } from "./segments";

// Position 0x6e7e… of manager 8453/0x2960…b7bc (task_289).
const at = (block: bigint, order: number, tl: number, tu: number, dL: bigint, p: bigint, time: number): LiquidityChange => ({
  block, order, tx: `0x${block.toString(16).padStart(64, "0")}`, time, salt: "0x01", poolId: "0x02", tickLower: tl, tickUpper: tu, liquidityDelta: dL, sqrtPriceX96: p,
});
const segments = buildSegments([
  at(63354489n, 1, -204400, -197200, 841366391264n, 3235682213014139589016383n, 1795861273),
  at(68094951n, 1, -204400, -197200, -841366391264n, 2997216784498246235472992n, 1796809955),
  at(68094951n, 2, -204400, -202800, 937585610653n, 2997216784498246235472992n, 1796809955),
]);
const now = { amount0: 501574859846063n, amount1: 2080456n };
const base = { now, dec0: 18, dec1: 6, price0: 1495.51, price1: 1 };

describe("positionIl", () => {
  it("measures the open segment and lists the closed one with what went back to idle", () => {
    const r = positionIl({ ...base, segments });
    expect(r.source).toBe("ledger");
    expect(r.current!.pct).toBeCloseTo(-0.0062, 3);
    expect(r.since).toBe(1796809955);
    expect(r.closed).toHaveLength(1);
    expect(r.closed[0].ilUsd).toBeCloseTo(-0.187, 3);
    expect(Number(r.closed[0].toIdle0) / 1e18).toBeCloseTo(0.005096, 5);
    expect(r.lifetimeUsd).toBeCloseTo(-0.205, 2);
  });

  it("keeps the opening deposit as the basis only while nothing changed the position", () => {
    const entry = { amount0: 4498210225415075n, amount1: 3691185n };
    expect(positionIl({ ...base, entry, events: [{ kind: "open" }, { kind: "fees" }] }).source).toBe("entry");
    const after = positionIl({ ...base, entry, events: [{ kind: "open" }, { kind: "recenter" }] });
    expect(after.source).toBe("none");
    expect(after.current).toBeUndefined();
  });
});
