import { describe, expect, it } from "vitest";
import { headBlock, lagVerdict } from "./lag.js";

describe("headBlock", () => {
  it("turns a bigint into a number and an absent answer into undefined, never NaN", () => {
    expect(headBlock(123n)).toBe(123);
    expect(headBlock(undefined)).toBeUndefined();
    expect(headBlock(Number.NaN)).toBeUndefined();
  });
});

describe("lagVerdict", () => {
  it("measures the lag and clamps the index running ahead at zero", () => {
    expect(lagVerdict(100, 110, 50)).toMatchObject({ lag_blocks: 10, stale: false });
    expect(lagVerdict(100, 98, 50)).toMatchObject({ head_block: 98, lag_blocks: 0, stale: false });
    expect(lagVerdict(100, 200, 50)).toMatchObject({ lag_blocks: 100, stale: true });
  });

  // task_109: a chain with no RPC client used to answer stale:false — unknown read as healthy.
  it("says null, not false, when the head cannot be read", () => {
    expect(lagVerdict(100, undefined, 50)).toEqual({ head_block: null, lag_blocks: null, budget_blocks: 50, stale: null });
    expect(lagVerdict(100, headBlock(undefined), 50).stale).toBeNull();
  });

  it("says null when there is no cursor or no budget either", () => {
    expect(lagVerdict(undefined, 110, 50).stale).toBeNull();
    expect(lagVerdict(100, 110, undefined)).toMatchObject({ lag_blocks: 10, budget_blocks: null, stale: null });
  });

  // task_246: 2026-11-11 the mainnet node rolled back to genesis and /healthz said lag 0, stale:false.
  it("says null, not false, when the head is far BELOW the index — the head source is broken", () => {
    expect(lagVerdict(26390217, 0, 50)).toEqual({ head_block: 0, lag_blocks: null, budget_blocks: 50, stale: null });
    expect(lagVerdict(1000, 949, 50)).toMatchObject({ lag_blocks: null, stale: null });
    expect(lagVerdict(1000, 950, 50)).toMatchObject({ lag_blocks: 0, stale: false });
  });
});
