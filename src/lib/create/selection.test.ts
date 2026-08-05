import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import { addSelected, patchRange, removeSelected, toSelected, toggleSelected } from "@/lib/create/selection";
import { recenterAutoRanges, poolCandidateKey, type PoolCandidate } from "@/lib/data/pools";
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

const other = (i: number) => cand(`0xbbbb00000000000000000000000000000000000${i}` as Address);

describe("addSelected", () => {
  it("rejects the ninth pool and the same reference back, so the click re-renders nothing", () => {
    const full = Array.from({ length: 8 }, (_, i) => other(i)).reduce(addSelected, []);
    expect(full).toHaveLength(8);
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
    expect(poolCandidateKey(lower)).toBe(poolCandidateKey(checksummed));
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
    const edited = patchRange(list, poolCandidateKey(list[0]), "tickLower", -50);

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
