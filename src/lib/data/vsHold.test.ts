import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import { vsHold } from "./vsHold";
import type { PositionView } from "@/lib/types";

// Manager 8453/0x2960…b7bc on 10.12 (task_289): 0.007 ETH + 10 USDC in, ETH at $1,480.
const ETH = "0x0000000000000000000000000000000000000000" as Address;
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913" as Address;
const pos = (amount0: bigint, amount1: bigint, fees0: bigint, fees1: bigint) =>
  ({ key: { currency0: ETH, currency1: USDC }, amount0, amount1, fees0, fees1 }) as unknown as PositionView;
const get = (a: Address) => ({ decimals: a === ETH ? 18 : 6 });
const price = (a: Address) => (a === ETH ? 1480 : a === USDC ? 1 : undefined);
const flows = new Map([
  [ETH, { deposited: 7000000000000000n, withdrawn: 0n }],
  [USDC, { deposited: 10000000n, withdrawn: 0n }],
]);

describe("vsHold", () => {
  it("puts the manager level with holding what went in", () => {
    const r = vsHold({
      flows,
      positions: [pos(2058010012715485n, 5748965n, 87536817174156n, 121981n), pos(501574859846063n, 2080456n, 2060261538360n, 19198n)],
      idleTokens: [ETH, USDC],
      idleBalances: [5554255596129124n, 246666n],
      protocolFeeBps: 1000,
      get,
      price,
    })!;
    expect(r.hodlUsd).toBeCloseTo(20.36, 2);
    expect(Math.abs(r.deltaUsd)).toBeLessThan(0.05);
  });

  it("refuses rather than guesses when a deposited currency has no price", () => {
    const r = vsHold({ flows, positions: [], idleTokens: [], idleBalances: [], protocolFeeBps: 0, get, price: (a) => (a === USDC ? 1 : undefined) });
    expect(r).toBeUndefined();
  });
});

describe("vsHold after a withdrawal (task_290)", () => {
  it("is level when 400 of 1000 USDC went to the owner and 600 sit idle", () => {
    const r = vsHold({
      flows: new Map([[USDC, { deposited: 1000_000000n, withdrawn: 400_000000n }]]),
      positions: [],
      idleTokens: [USDC],
      idleBalances: [600_000000n],
      protocolFeeBps: 1000,
      get,
      price,
    })!;
    expect(r.hodlUsd).toBeCloseTo(600, 6);
    expect(Math.abs(r.deltaUsd)).toBeLessThan(1e-6);
  });
});

describe("vsHold with ETH sent to a stable manager (task_292)", () => {
  it("does not count a deposit in a currency the holdings side cannot see", () => {
    const r = vsHold({
      flows: new Map([
        [USDC, { deposited: 1000_000000n, withdrawn: 0n }],
        [ETH, { deposited: 10n ** 17n, withdrawn: 0n }],
      ]),
      positions: [],
      idleTokens: [USDC],
      idleBalances: [1000_000000n],
      protocolFeeBps: 1000,
      get,
      price,
    })!;
    expect(r.hodlUsd).toBeCloseTo(1000, 6);
    expect(Math.abs(r.deltaUsd)).toBeLessThan(1e-6);
  });
});

describe("vsHold on a stable manager holding ETH idle (task_298)", () => {
  it("is level when the ETH deposit is in the flows and the ETH is in idle", () => {
    const r = vsHold({
      flows: new Map([
        [USDC, { deposited: 1000_000000n, withdrawn: 0n }],
        [ETH, { deposited: 10n ** 16n, withdrawn: 0n }],
      ]),
      positions: [],
      idleTokens: [USDC, ETH],
      idleBalances: [1000_000000n, 10n ** 16n],
      protocolFeeBps: 1000,
      get,
      price,
    })!;
    expect(r.hodlUsd).toBeCloseTo(1014.8, 6);
    expect(Math.abs(r.deltaUsd)).toBeLessThan(1e-6);
  });
});
