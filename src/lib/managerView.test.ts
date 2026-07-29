import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import { assembleManagerView, idleView } from "./managerView";
import type { PoolKey } from "./types";

const OWNER = "0xB72993EbB94dc20E4140AFc99A4BC5E42D3d93B2" as Address;
const TREASURY = "0x430D09A7969A5c6eF2fb5DcE40972d6e66eF5E33" as Address;
const NATIVE = "0x0000000000000000000000000000000000000000" as Address;
const USDC = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831" as Address;
const WBTC = "0x2f2a2543B76A4166549F7aaB2e75Bef0aefC5B0f" as Address;
const USDT = "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9" as Address;

const key = (c0: Address, c1: Address, fee: number, ts: number): PoolKey => ({
  currency0: c0,
  currency1: c1,
  fee,
  tickSpacing: ts,
  hooks: NATIVE,
});

describe("assembleManagerView", () => {
  it("builds managed idle index-aligned and wraps pool keys as PoolConfig", () => {
    const bal: Record<string, bigint> = {
      [NATIVE.toLowerCase()]: 5n,
      [USDC.toLowerCase()]: 0n,
      [WBTC.toLowerCase()]: 7n,
      [USDT.toLowerCase()]: 25n,
    };
    const v = assembleManagerView({
      owner: OWNER,
      protocolFeeBps: 1000,
      treasury: TREASURY,
      managedStables: [NATIVE, USDC, WBTC],
      pools: [key(NATIVE, USDC, 500, 10), key(WBTC, USDC, 3000, 60)],
      balanceOf: (t) => bal[t.toLowerCase()] ?? 0n,
      extraStables: [USDC, USDT], // USDC already managed → skipped; USDT is unmanaged
    });

    expect(v.owner).toBe(OWNER);
    expect(v.protocolFeeBps).toBe(1000);
    expect(v.managedStables).toEqual([NATIVE, USDC, WBTC]);
    expect(v.idleBalances).toEqual([5n, 0n, 7n]); // index-aligned to managedStables
    expect(v.pools).toHaveLength(2);
    expect(v.pools[0].key.fee).toBe(500);
    // Identity-only config: the manager exposes no range, so it must stay undefined rather than be
    // filled with a placeholder the guard would then compare a live tick against.
    expect(v.pools[0].tickLower).toBeUndefined();
    expect(v.pools[0].tickUpper).toBeUndefined();
    // idleExtra: only unmanaged tokens with a non-zero balance (USDC filtered as managed)
    expect(v.idleExtra).toEqual([{ token: USDT, balance: 25n }]);
  });

  it("omits unmanaged stablecoins with a zero balance", () => {
    const v = assembleManagerView({
      owner: OWNER,
      protocolFeeBps: 1000,
      treasury: TREASURY,
      managedStables: [USDC],
      pools: [],
      balanceOf: () => 0n,
      extraStables: [USDT],
    });
    expect(v.idleExtra).toEqual([]);
  });
});

describe("idleView", () => {
  it("unions managed stables and idleExtra, keeping balances aligned", () => {
    const view = {
      owner: OWNER,
      protocolFeeBps: 1000,
      treasury: TREASURY,
      managedStables: [NATIVE, USDC] as Address[],
      idleBalances: [5n, 0n],
      pools: [],
      idleExtra: [{ token: USDT, balance: 25n }],
    };
    const { tokens, balances } = idleView(view);
    expect(tokens).toEqual([NATIVE, USDC, USDT]);
    expect(balances).toEqual([5n, 0n, 25n]);
  });

  it("returns empty arrays for an undefined view", () => {
    expect(idleView(undefined)).toEqual({ tokens: [], balances: [] });
  });
});
