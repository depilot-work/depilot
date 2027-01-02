import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import {
  addSelected,
  mixesNativeAndWrapped,
  patchRange,
  poolIssue,
  removeSelected,
  selectionKey,
  toSelected,
  toggleSelected,
} from "@/lib/create/selection";
import { MAX_POOLS, recenterAutoRanges, type PoolCandidate } from "@/lib/data/pools";
import { poolIdOf } from "@/lib/planner/allocate";

const ZERO = "0x0000000000000000000000000000000000000000" as Address;
const USDC = "0xaaaa000000000000000000000000000000000001" as Address;
const USDT = "0xaaaa000000000000000000000000000000000002" as Address;

const cand = (currency1: Address, over: Partial<PoolCandidate> = {}): PoolCandidate => ({
  currency0: USDC,
  currency1,
  fee: 100,
  tickSpacing: 1,
  hooks: ZERO,
  ...over,
});

const other = (i: number) => cand(`0xbbbb${String(i).padStart(36, "0")}` as Address);

describe("addSelected", () => {
  // Written against MAX_POOLS rather than a literal: the cap is the contract's (BaseLPManager.MAX_POOLS,
  // 8 before the 2026-09-08 release, 32 after), and a test that hardcodes the old number is how the UI
  // kept refusing a ninth pool for a contract that accepts thirty-two.
  it("rejects the pool past the cap and hands the same reference back, so the click re-renders nothing", () => {
    const full = Array.from({ length: MAX_POOLS }, (_, i) => other(i)).reduce(addSelected, []);
    expect(full).toHaveLength(MAX_POOLS);
    expect(addSelected(full, cand(USDT))).toBe(full);
  });

  it("rejects a duplicate the same way", () => {
    const one = addSelected([], cand(USDT));
    expect(addSelected(one, cand(USDT))).toBe(one);
  });

  // The discovery sources hand back lowercase ids; the token list behind manual entry hands back
  // checksummed ones. Without a lowercased key the same pool takes two of the eight slots.
  it("dedupes across address casing", () => {
    const lower = cand(USDT);
    const checksummed = cand(USDT.toUpperCase().replace("0X", "0x") as Address, {
      currency0: USDC.toUpperCase().replace("0X", "0x") as Address,
    });
    expect(selectionKey(lower)).toBe(selectionKey(checksummed));
    const one = addSelected([], lower);
    expect(addSelected(one, checksummed)).toBe(one);
  });
});

describe("toggleSelected", () => {
  it("removes a selected pool even when the manager is full", () => {
    const full = Array.from({ length: 8 }, (_, i) => other(i)).reduce(addSelected, []);
    expect(toggleSelected(full, other(3))).toHaveLength(7);
  });

  it("adds an unselected one", () => {
    expect(toggleSelected([], cand(USDT))).toHaveLength(1);
  });
});

describe("removeSelected", () => {
  it("returns the same reference when the key is not there", () => {
    const one = addSelected([], cand(USDT));
    expect(removeSelected(one, "nope")).toBe(one);
  });
});

describe("patchRange with recenterAutoRanges", () => {
  it("opts only the edited pool out of auto re-centering", () => {
    const list = [cand(USDT), other(1)].reduce(addSelected, []);
    const edited = patchRange(list, selectionKey(list[0]), "tickLower", -50);

    expect(edited[0].tickLower).toBe(-50);
    expect(edited[0].autoRange).toBe(false);
    expect(edited[1].autoRange).toBe(true);

    // Both pools have a live tick now; only the untouched one may move. recenterAutoRanges keys on
    // the real poolId, so build the map the same way it reads it.
    const ticks = Object.fromEntries(
      edited.map((s) => [
        poolIdOf({ currency0: s.currency0, currency1: s.currency1, fee: s.fee, tickSpacing: s.tickSpacing, hooks: ZERO }).toLowerCase(),
        7000,
      ]),
    );
    const after = recenterAutoRanges(edited, ticks);
    expect(after[0].tickLower).toBe(-50);
    expect(after[1].tickLower).not.toBe(edited[1].tickLower);
  });
});

describe("toSelected", () => {
  // A cross-decimal pair trades far from tick 0 (DAI 18 / USDT 6 sits near -276324), so seeding a
  // range around zero would create a manager whose only range never contains the price.
  it("seeds a cross-decimal pair around its parity tick, not zero", () => {
    const s = toSelected(cand(USDT, { tickSpacing: 10, decimals0: 18, decimals1: 6 }));
    expect(s.tickUpper).toBeLessThan(-200_000);
    expect(s.autoRange).toBe(true);
  });
});

describe("selectionKey", () => {
  // Same pair, same fee, different spacing are two real pools on v4 — and keying without the spacing
  // is what made a candidate with an unresolved (0) spacing impossible to replace from the Manual tab.
  it("separates pools that differ only by tick spacing", () => {
    const broken = cand(USDT, { tickSpacing: 0 });
    const fixed = cand(USDT, { tickSpacing: 1 });
    expect(selectionKey(broken)).not.toBe(selectionKey(fixed));
    const list = addSelected([], broken);
    const both = addSelected(list, fixed);
    expect(both).toHaveLength(2);
  });
});

describe("poolIssue", () => {
  it("names an unresolved tick spacing for either product", () => {
    const p = toSelected(cand(USDT, { tickSpacing: 0 }));
    expect(poolIssue(p, "stable")).toMatch(/Tick spacing is unknown/);
    expect(poolIssue(p, "volatile")).toMatch(/Tick spacing is unknown/);
  });

  it("is silent for volatile on a range it will never read", () => {
    const p = { ...toSelected(cand(USDT, { tickSpacing: 10 })), tickLower: 5, tickUpper: 5 };
    expect(poolIssue(p, "volatile")).toBeUndefined();
    expect(poolIssue(p, "stable")).toBeDefined();
  });

  // The two hand-edit mistakes Advanced can now make, which the old copy blamed on tick spacing.
  it("distinguishes an inverted range from one off the spacing grid", () => {
    const base = toSelected(cand(USDT, { tickSpacing: 10 }));
    expect(poolIssue({ ...base, tickLower: 100, tickUpper: 100 }, "stable")).toMatch(/lower tick must be below/i);
    expect(poolIssue({ ...base, tickLower: 105, tickUpper: 200 }, "stable")).toMatch(/multiples of 10/);
    expect(poolIssue({ ...base, tickLower: -100, tickUpper: 200 }, "stable")).toBeUndefined();
  });
});

describe("mixesNativeAndWrapped (task_338)", () => {
  const ETH = "0x0000000000000000000000000000000000000000" as Address;
  const WETH = "0x4200000000000000000000000000000000000006" as Address;
  const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as Address;
  it("flags a set with both native ETH and WETH pools", () => {
    expect(mixesNativeAndWrapped([{ currency0: ETH, currency1: USDC }, { currency0: USDC, currency1: WETH }], WETH)).toBe(true);
  });
  it("is quiet for one kind only, or where WETH is unknown", () => {
    expect(mixesNativeAndWrapped([{ currency0: ETH, currency1: USDC }], WETH)).toBe(false);
    expect(mixesNativeAndWrapped([{ currency0: USDC, currency1: WETH }], WETH)).toBe(false);
    expect(mixesNativeAndWrapped([{ currency0: ETH, currency1: USDC }, { currency0: USDC, currency1: WETH }], undefined)).toBe(false);
  });
  it("compares the WETH address case-insensitively", () => {
    expect(mixesNativeAndWrapped([{ currency0: ETH, currency1: USDC }, { currency0: USDC, currency1: WETH.toUpperCase().replace("0X", "0x") as Address }], WETH)).toBe(true);
  });
});
