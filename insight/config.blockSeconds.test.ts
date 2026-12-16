import { describe, expect, it } from "vitest";
import { maxLagBlocks } from "./config.js";

// task_295: the ledger's "scanning" threshold is maxLagBlocks(chain, 300) + 10, and the scanner at head
// sleeps 60 s between passes. On Base (≈ 0.2 s blocks) a 2 s nominal made the budget 160 blocks — less
// than one pause — so a healthy ledger read "scanning" about half of every minute.
describe("maxLagBlocks", () => {
  it("converts five minutes on Base at 0.2 s per block", () => {
    expect(maxLagBlocks(8453, 300)).toBe(1500);
  });

  it("leaves the other chains as they were", () => {
    expect(maxLagBlocks(1, 300)).toBe(25);
    expect(maxLagBlocks(130, 300)).toBe(300);
    expect(maxLagBlocks(42161, 300)).toBe(1200);
  });

  it("gives every known chain more blocks than it produces in one 60 s scanner pause", () => {
    for (const chainId of [1, 130, 8453, 42161]) {
      const perSecond = { 1: 1 / 12, 130: 1, 8453: 5, 42161: 4 }[chainId]!;
      expect(maxLagBlocks(chainId, 300)!).toBeGreaterThan(60 * perSecond);
    }
  });

  it("knows nothing about an unlisted chain", () => {
    expect(maxLagBlocks(999999, 300)).toBeUndefined();
  });
});
