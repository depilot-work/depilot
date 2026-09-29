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

// Reader.oracleReference — the audit's M5 and U6. The meaning of the reads lives in the shared
// oracleReferenceFromStatus; what is pinned here is that the Reader feeds it the whole round (the age,
// not just the answer) and CHAIN time, and drops a feed registered with a zero aggregator.
describe("Reader.oracleReference", () => {
  const USDC = "0x1000000000000000000000000000000000000001" as Address;
  const WETH = "0x2000000000000000000000000000000000000002" as Address;
  const AGG0 = "0x3000000000000000000000000000000000000003" as Address;
  const AGG1 = "0x4000000000000000000000000000000000000004" as Address;
  const ORACLE = "0x6000000000000000000000000000000000000006" as Address;
  const key = { currency0: USDC, currency1: WETH, fee: 3000, tickSpacing: 60, hooks: "0x0000000000000000000000000000000000000000" as Address };
  const NOW = 1_800_000_000n;

  function oracleReader(opts: { updatedAt1?: bigint; agg1?: Address; now?: bigint | Error }) {
    const status = {
      oracle: ORACLE,
      isChainlinkLike: true,
      maxDeviationBps: 100,
      maxSpotDeviationBps: 50,
      maxMidOffsetBps: 10,
      sequencerUptimeFeed: "0x0000000000000000000000000000000000000000",
      sequencerGracePeriod: 3600,
      feeds: [
        { currency: USDC, aggregator: AGG0, heartbeat: 86_400, feedDecimals: 8, tokenDecimals: 6 },
        { currency: WETH, aggregator: opts.agg1 ?? AGG1, heartbeat: 3600, feedDecimals: 8, tokenDecimals: 18 },
      ],
    };
    const readContract = vi.fn(async ({ functionName, address }: { functionName: string; address: Address }) => {
      if (functionName === "oracleStatus") return status;
      if (functionName === "latestRoundData") {
        return address === AGG0
          ? [1n, 100_000_000n, 0n, NOW - 60n, 1n] // $1, a minute old
          : [1n, 300_000_000_000n, 0n, opts.updatedAt1 ?? NOW - 60n, 1n]; // $3000
      }
      throw new Error(`unexpected ${functionName}`);
    });
    const getBlock = vi.fn(async () => {
      if (opts.now instanceof Error) throw opts.now;
      return { timestamp: opts.now ?? NOW };
    });
    return new Reader({ readContract, getBlock } as never, 42161, { lens: LENS, fromBlock: 0n });
  }

  it("carries the reference, all three bounds and no stale feed on fresh answers", async () => {
    const ref = await oracleReader({}).oracleReference(MANAGER, key);
    expect(ref).toMatchObject({ missing: [], stale: [], maxDeviationBps: 100, maxSpotDeviationBps: 50, maxMidOffsetBps: 10, oracle: ORACLE });
    expect(ref.tick).toBe(Math.round(ref.tickExact!));
  });

  it("names the currency whose feed is past its heartbeat, by chain time", async () => {
    const ref = await oracleReader({ updatedAt1: NOW - 3601n }).oracleReference(MANAGER, key);
    expect(ref.stale).toEqual([WETH]);
    // Still a reference to centre on — just not one the oracle will act on right now.
    expect(ref.tick).toBeDefined();
  });

  it("leaves the age unjudged when the block cannot be read", async () => {
    const ref = await oracleReader({ updatedAt1: NOW - 3601n, now: new Error("rpc down") }).oracleReference(MANAGER, key);
    expect(ref.stale).toEqual([]);
  });

  it("treats a zero aggregator as no feed, as the contract does", async () => {
    const ref = await oracleReader({ agg1: "0x0000000000000000000000000000000000000000" }).oracleReference(MANAGER, key);
    expect(ref.missing).toEqual([WETH]);
    expect(ref.tick).toBeUndefined();
  });
});
