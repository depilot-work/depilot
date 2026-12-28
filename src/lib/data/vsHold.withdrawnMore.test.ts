import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import { parseLedger, type ManagerLedger } from "./ledgerApi";
import fixture from "./__fixtures__/manager-42161-5bad.json";
import { managerResult } from "./managerResult";
import { vsHold } from "./vsHold";

// More withdrawn than deposited (task_325): Arbitrum 0x2281…f4 put in $73.43, took out $106.54 and is empty.
const USDC = "0xaf88d065e77c8cc2239327c5edb3a432268e5831" as Address;
const get = () => ({ decimals: 6 });
const price = (a: Address) => (a === USDC ? 1 : undefined);
const flows = new Map([[USDC, { deposited: 1000_000000n, withdrawn: 1010_000000n }]]);

describe("vsHold when more was withdrawn than deposited (task_325)", () => {
  it("keeps the dollar amounts and leaves only the percentage out", () => {
    const r = vsHold({ flows, positions: [], idleTokens: [USDC], idleBalances: [0n], protocolFeeBps: 0, get, price });
    expect(r).toBeDefined();
    expect(r!.hodlUsd).toBeCloseTo(-10, 6);
    expect(r!.holdingsUsd).toBe(0);
    expect(r!.deltaUsd).toBeCloseTo(10, 6);
    expect(r!.pct).toBeUndefined();
  });

  it("still refuses when the deposit has no price", () => {
    const r = vsHold({ flows, positions: [], idleTokens: [USDC], idleBalances: [0n], protocolFeeBps: 0, get, price: () => undefined });
    expect(r).toBeUndefined();
  });

  it("gives the Result rows, and they add up to the cent", () => {
    const hold = vsHold({ flows, positions: [], idleTokens: [USDC], idleBalances: [0n], protocolFeeBps: 0, get, price })!;
    const base = parseLedger(fixture.ledger);
    const ledger: ManagerLedger = { ...base, positions: new Map(), flowsUsd: { deposited: 1000, withdrawn: 1010 }, unpriced: [], noPrice: [] };
    const r = managerResult({ ledger, loading: false, hold, todayUnpriced: [], feesUsd: 0, feesLowerBound: false, ilUsd: 0, symbol: () => "USDC" });
    expect(r.state).toBe("ready");
    if (r.state !== "ready") return;
    const { invested, now, result, market, vsHold: vs, fees, il, other } = r.rows;
    expect(invested).toBe(-10);
    expect(now).toBe(0);
    expect(result).toBe(10);
    expect(Math.round((now - invested) * 100)).toBe(Math.round(result * 100));
    expect(Math.round((market + vs) * 100)).toBe(Math.round(result * 100));
    expect(Math.round((fees + il + other) * 100)).toBe(Math.round(vs * 100));
  });
});
