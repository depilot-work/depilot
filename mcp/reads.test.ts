import { describe, it, expect, vi } from "vitest";
import type { Address, Hex } from "viem";
import { Reader } from "./reads.js";

// Reader.stableRange — the audit's R6. The range a Stable manager mints at is public (`rangeOf`, and
// `UniLens.stableRanges` over it); each source below is the fallback for the one before it, and none
// of them answering is `undefined`, never a placeholder range.

const MANAGER = "0x4444444444444444444444444444444444444444" as Address;
const LENS = "0x5555555555555555555555555555555555555555" as Address;
const POOL = `0x${"aa".repeat(32)}` as Hex;
const OTHER = `0x${"bb".repeat(32)}` as Hex;

type Answers = {
  stableRanges?: () => unknown;
  rangeOf?: () => unknown;
  positions?: () => unknown;
};

function readerFor(answers: Answers, lens: Address | undefined = LENS) {
  const readContract = vi.fn(async ({ functionName }: { functionName: keyof Answers }) => {
    const answer = answers[functionName];
    if (!answer) throw new Error(`execution reverted (${functionName})`);
    return answer();
  });
  const reader = new Reader({ readContract } as never, 42161, { lens, fromBlock: 0n });
  return { reader, readContract };
}

const position = (salt: Hex, tickLower: number, tickUpper: number, liquidity = 1n) => ({ salt, tickLower, tickUpper, liquidity });

describe("Reader.stableRange", () => {
  it("takes the lens's answer for the pool", async () => {
    const { reader } = readerFor({
      stableRanges: () => [
        { poolId: OTHER, tickLower: -10, tickUpper: 10 },
        { poolId: POOL.toUpperCase().replace("0X", "0x"), tickLower: -100, tickUpper: 100 },
      ],
    });
    expect(await reader.stableRange(MANAGER, POOL)).toEqual({ tickLower: -100, tickUpper: 100, source: "lens" });
  });

  it("falls back to rangeOf when the lens has no such call", async () => {
    const { reader } = readerFor({ rangeOf: () => [-50, 50] });
    expect(await reader.stableRange(MANAGER, POOL)).toEqual({ tickLower: -50, tickUpper: 50, source: "rangeOf" });
  });

  it("reads rangeOf directly on a chain with no lens", async () => {
    const { reader } = readerFor({ rangeOf: () => [-50, 50] }, undefined);
    expect(await reader.stableRange(MANAGER, POOL)).toEqual({ tickLower: -50, tickUpper: 50, source: "rangeOf" });
  });

  // 0/0 is the mapping's default for a pool the manager does not know, not a range at zero.
  it("does not take 0/0 for a range", async () => {
    const { reader } = readerFor({ stableRanges: () => [{ poolId: POOL, tickLower: 0, tickUpper: 0 }], rangeOf: () => [0, 0] });
    expect(await reader.stableRange(MANAGER, POOL)).toBeUndefined();
  });

  it("falls back to the open position whose salt is the poolId", async () => {
    const { reader } = readerFor({
      positions: () => [position(OTHER, -10, 10), position(POOL, -60, 60)],
    });
    expect(await reader.stableRange(MANAGER, POOL)).toEqual({ tickLower: -60, tickUpper: 60, source: "position" });
  });

  it("ignores a withdrawn position", async () => {
    const { reader } = readerFor({ positions: () => [position(POOL, -60, 60, 0n)] });
    expect(await reader.stableRange(MANAGER, POOL)).toBeUndefined();
  });

  it("is undefined when nothing answers", async () => {
    const { reader } = readerFor({});
    expect(await reader.stableRange(MANAGER, POOL)).toBeUndefined();
  });
});
