import { describe, expect, it } from "vitest";
import fixture from "./__fixtures__/manager-42161-5bad.json";
import { ledgerBehind, parseLedger } from "./ledgerApi";
import { managerResult } from "./managerResult";
import type { VsHold } from "./vsHold";

// task_326: the ledger's cursor against the block of this tab's last transaction on the manager. A ledger
// that has not reached it holds the deposits from before, against balances from after.

const { cursor: _cursor, ...noCursorWire } = fixture.ledger as Record<string, unknown>;
void _cursor;
const priced = { ...parseLedger(fixture.ledger), flowsUsd: { deposited: 1000, withdrawn: 0 }, unpriced: [], noPrice: [] };
const hold = { holdingsUsd: 2000, hodlUsd: 1000, deltaUsd: 1000, pct: 1 } as unknown as VsHold;
const args = { ledger: priced, hold, todayUnpriced: [], feesUsd: 0, feesLowerBound: false, ilUsd: 0, symbol: (c: string) => c };

describe("ledger cursor (task_326)", () => {
  it("reads the cursor insight sends, and none from an insight that sends none", () => {
    expect(parseLedger(fixture.ledger).cursor).toBe(535934073n);
    const old = parseLedger(noCursorWire);
    expect(old.status).toBe(parseLedger(fixture.ledger).status);
    expect("cursor" in old).toBe(false);
    expect(parseLedger({ ...noCursorWire, cursor: "not a block" }).cursor).toBeUndefined();
  });

  it("behind the transaction's block → the result is loading; at or past it → ready", () => {
    const behind = ledgerBehind({ ...priced, cursor: 99n }, 100n);
    const caught = ledgerBehind({ ...priced, cursor: 100n }, 100n);
    expect(behind).toBe(true);
    expect(caught).toBe(false);
    expect(managerResult({ ...args, loading: behind }).state).toBe("loading");
    expect(managerResult({ ...args, loading: caught }).state).toBe("ready");
  });

  it("without a cursor or without a block nothing is waited for", () => {
    expect(ledgerBehind(parseLedger(noCursorWire), 100n)).toBe(false);
    expect(ledgerBehind({ ...priced, cursor: 1n }, undefined)).toBe(false);
    expect(ledgerBehind(undefined, 100n)).toBe(false);
  });
});
