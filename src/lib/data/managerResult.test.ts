import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import fixture from "./__fixtures__/manager-42161-5bad.json";
import { parseLedger, type ManagerLedger } from "./ledgerApi";
import { managerIlUsd, managerResult } from "./managerResult";
import { vsHold } from "./vsHold";
import type { PositionView } from "@/lib/types";

// Manager 42161/0x5bad…8918 (task_300), ETH/UNI: 0.99 ETH deposited at $2,238.84 (Chainlink at the
// deposit's block), two recenters since. Ledger and lens read on 2026-12-23; prices of that day.
const ETH = "0x0000000000000000000000000000000000000000" as Address;
const UNI = "0xfa7f8980b0f1e64a2062791cc3b0871572f1f7f0" as Address;
const PRICES: Record<string, number> = { [ETH]: 1527.27, [UNI]: 4.24 };
const get = (a: Address) => ({ decimals: 18, symbol: a.toLowerCase() === ETH ? "ETH" : a.toLowerCase() === UNI ? "UNI" : "?" });
const price = (a: Address) => PRICES[a.toLowerCase()];

const big = (v: string) => BigInt(v);
const positions = fixture.positions.map((p) => ({
  ...p,
  liquidity: big(p.liquidity),
  openedAt: big(p.openedAt),
  sqrtPriceX96: big(p.sqrtPriceX96),
  amount0: big(p.amount0),
  amount1: big(p.amount1),
  fees0: big(p.fees0),
  fees1: big(p.fees1),
})) as unknown as PositionView[];
const pools = positions.map((p) => ({ key: p.key }));
// What insight serves once the deposit is priced: 0.99 ETH × 2,238.83892072.
const priced = (l: ManagerLedger): ManagerLedger => ({ ...l, flowsUsd: { deposited: 0.99 * 2238.83892072, withdrawn: 0 }, unpriced: [], noPrice: [] });
const ledger = priced(parseLedger(fixture.ledger));
const idleTokens = fixture.managed.map((m) => m.currency as Address);
const idleBalances = fixture.managed.map((m) => big(m.idle));
const hold = vsHold({ flows: ledger.flows, positions, idleTokens, idleBalances, protocolFeeBps: fixture.protocolFeeBps, get, price })!;

const base = {
  ledger,
  loading: false,
  hold,
  todayUnpriced: [],
  feesUsd: 21.3,
  feesLowerBound: false,
  ilUsd: -94.1,
  symbol: (c: string) => get(c as Address).symbol,
};

describe("managerIlUsd", () => {
  it("sums the impermanent loss of every segment of the manager's position, as the card does", () => {
    const il = managerIlUsd({ ledger, positions, pools, get, price })!;
    // Five stretches: two that opened and closed within a minute, two recenters, and the open one.
    expect(ledger.positions.get(positions[0].salt.toLowerCase())!.segments).toHaveLength(5);
    expect(il).toBeLessThan(0);
    expect(il).toBeGreaterThan(-200);
  });

  it("does not sum without a position: one the ledger has no history for, or one it could not verify", () => {
    const missing = { ...ledger, positions: new Map() };
    expect(managerIlUsd({ ledger: missing, positions, pools, get, price })).toBeUndefined();
    const unverified = { ...ledger, positions: new Map([...ledger.positions].map(([k, v]) => [k, { ...v, verified: false }])) };
    expect(managerIlUsd({ ledger: unverified, positions, pools, get, price })).toBeUndefined();
  });

  it("measures a closed position through the manager's pool, and refuses when that pool is gone", () => {
    expect(managerIlUsd({ ledger, positions: [], pools, get, price })).toBeDefined();
    expect(managerIlUsd({ ledger, positions: [], pools: [], get, price })).toBeUndefined();
  });

  it("refuses without today's price of a coin of the pair", () => {
    expect(managerIlUsd({ ledger, positions, pools, get, price: (a) => (a.toLowerCase() === ETH ? 1527.27 : undefined) })).toBeUndefined();
  });
});

describe("managerResult", () => {
  it("tells the owner's question: −$886 against what went in, most of it the market", () => {
    // hold = what the manager holds now (positions, fees after the protocol's share, idle) vs 0.99 ETH today.
    expect(hold.hodlUsd).toBeCloseTo(0.99 * 1527.27, 6);
    const r = managerResult(base);
    expect(r.state).toBe("ready");
    if (r.state !== "ready") return;
    const { invested, now, result, market, vsHold: mgr, fees, il, other } = r.rows;
    expect(invested).toBe(2216.45);
    expect(market).toBe(Math.round((0.99 * 1527.27 - 2216.45) * 100) / 100); // −704.45
    expect(market).toBeCloseTo(-704.45, 2);
    // The printed rows add up to the cent: result = market + manager, manager = fees + IL + the rest.
    expect(Math.round((market + mgr) * 100)).toBe(Math.round(result * 100));
    expect(Math.round((fees + il + other) * 100)).toBe(Math.round(mgr * 100));
    expect(Math.round((now - invested) * 100)).toBe(Math.round(result * 100));
  });

  it("is loading while anything it needs is", () => {
    expect(managerResult({ ...base, loading: true }).state).toBe("loading");
  });

  it("shows nothing for a manager nobody deposited to", () => {
    expect(managerResult({ ...base, ledger: { ...ledger, flowList: [] } }).state).toBe("empty");
  });

  it.each([
    [{ ledger: undefined }, "did not answer"],
    [{ ledger: { ...ledger, status: "unavailable" as const } }, "unavailable"],
    [{ ledger: { ...ledger, status: "scanning" as const } }, "has not reached this manager"],
    [{ ledger: { ...ledger, status: "incomplete" as const } }, "does not add up"],
    [{ ledger: { ...ledger, noPrice: [UNI], unpriced: [UNI], flowsUsd: undefined } }, "no price history for UNI"],
    [{ ledger: { ...ledger, unpriced: [ETH], flowsUsd: undefined } }, "still being priced"],
    [{ todayUnpriced: [UNI] }, "no USD price today for UNI"],
    [{ hold: undefined }, "no USD price today"],
    [{ feesUsd: undefined }, "fees"],
    [{ ilUsd: undefined }, "impermanent loss"],
  ])("gives one reason instead of a partial breakdown: %o", (over, reason) => {
    const r = managerResult({ ...base, ...over });
    expect(r.state).toBe("unavailable");
    expect(r.state === "unavailable" && r.reason).toContain(reason);
  });
});

describe("parseLedger with prices (task_300)", () => {
  it("keeps each flow's value and the totals", () => {
    const l = parseLedger({
      ...fixture.ledger,
      flowList: [{ ...fixture.ledger.flowList[0], priceUsd: 2238.83892072, valueUsd: 2216.4505315128, priceSource: "chainlink" }],
      flowsUsd: { deposited: 2216.4505315128, withdrawn: 0 },
      unpriced: [],
      noPrice: [],
    });
    expect(l.flowList).toEqual([{ block: 522398052n, kind: "deposit", currency: ETH, amount: 990000000000000000n, valueUsd: 2216.4505315128 }]);
    expect(l.flowsUsd).toEqual({ deposited: 2216.4505315128, withdrawn: 0 });
    expect(l.unpriced).toEqual([]);
  });

  it("reads an insight without prices as every currency not priced yet", () => {
    const l = parseLedger(fixture.ledger);
    expect(l.flowsUsd).toBeUndefined();
    expect(l.unpriced).toEqual([ETH]);
    expect(l.noPrice).toEqual([]);
  });

  it("names the currencies no source has a price for", () => {
    const l = parseLedger({ ...fixture.ledger, unpriced: [UNI.toUpperCase().replace("0X", "0x")], noPrice: [UNI] });
    expect(l.unpriced).toEqual([UNI]);
    expect(l.noPrice).toEqual([UNI]);
  });
});
