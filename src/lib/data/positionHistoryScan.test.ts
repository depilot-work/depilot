import { describe, expect, it } from "vitest";
import { encodeAbiParameters, encodeEventTopics, encodeFunctionData, toEventSelector, type Hex } from "viem";
import { VolatileLPManagerAbi } from "@abi/index";
import {
  ALLOCATED,
  FEES_COLLECTED,
  LIQUIDITY_MOVED,
  RECENTERED,
  REINVESTED,
  fetchPositionHistory,
  type HistoryClient,
} from "./positionHistory";

// The on-chain fallback's scan path, which had no coverage while it was four separate salt-filtered
// queries and now has to demux ONE unfiltered query by topics. Everything that could silently go
// wrong in that change is a case here: dropping Allocated (which has no salt and would vanish under
// an args filter, taking the entry basket with it), leaking another position's events in, and losing
// the retry/truncation semantics the card's caveat depends on.

const MANAGER = "0x60723973abf3bbc2ce7eb4400b728390d55e264b" as const;
const SALT = "0x8cd1b9d44aab4ea964a3b0510b67bbdb61db84c3e733feb8ff6b7275c0a1559f" as Hex;
const OTHER_SALT = "0x465f393be599ff526837ccfa5a5f3a09719fa5b057ee70a20844ff038147abaa" as Hex;
const TX = "0xaa".padEnd(66, "0") as Hex;

type Log = { data: Hex; topics: Hex[]; blockNumber: bigint; transactionHash: Hex };

const feesLog = (salt: Hex, fees0: bigint, fees1: bigint, blockNumber: bigint): Log => ({
  topics: encodeEventTopics({ abi: [FEES_COLLECTED], args: { salt } }) as Hex[],
  data: encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [fees0, fees1]),
  blockNumber,
  transactionHash: TX,
});

const reinvestLog = (salt: Hex, blockNumber: bigint): Log => ({
  topics: encodeEventTopics({ abi: [REINVESTED], args: { salt } }) as Hex[],
  data: encodeAbiParameters([{ type: "uint128" }], [1n]),
  blockNumber,
  transactionHash: TX,
});

const recenterLog = (salt: Hex, lower: number, upper: number, blockNumber: bigint): Log => ({
  topics: encodeEventTopics({ abi: [RECENTERED], args: { salt } }) as Hex[],
  data: encodeAbiParameters([{ type: "int24" }, { type: "int24" }, { type: "uint128" }], [lower, upper, 5n]),
  blockNumber,
  transactionHash: TX,
});

const movedLog = (fromSalt: Hex, toSalt: Hex, liquidityPulled: bigint, blockNumber: bigint, transactionHash: Hex = TX): Log => ({
  topics: encodeEventTopics({ abi: [LIQUIDITY_MOVED], args: { fromSalt, toSalt } }) as Hex[],
  data: encodeAbiParameters([{ type: "uint128" }], [liquidityPulled]),
  blockNumber,
  transactionHash,
});

const allocatedLog = (blockNumber: bigint, transactionHash: Hex = TX): Log => ({
  topics: [toEventSelector(ALLOCATED)],
  data: encodeAbiParameters([{ type: "uint256" }], [1n]),
  blockNumber,
  transactionHash,
});

function allocateCalldata(legs: Array<{ salt: Hex; amount0Desired: bigint; amount1Desired: bigint }>): Hex {
  return encodeFunctionData({
    abi: VolatileLPManagerAbi,
    functionName: "allocate",
    args: [
      legs.map((l) => ({
        poolId: ("0x" + "11".repeat(32)) as Hex,
        salt: l.salt,
        tickLower: -60,
        tickUpper: 60,
        zeroForOne: true,
        swapAmountIn: 0n,
        swapPriceLimit: 0n,
        minAmountOut: 0n,
        amount0Desired: l.amount0Desired,
        amount1Desired: l.amount1Desired,
        minLiquidity: 0n,
      })),
    ],
  });
}

type ClientOpts = {
  logs: Log[];
  calldata?: Hex;
  /** Chain head. Above the 10k chunk size this forces the chunked path instead of the short-circuit. */
  latest?: bigint;
  /** Fail the getLogs call this many times before succeeding. */
  failLogsTimes?: number;
};

function fakeClient(opts: ClientOpts) {
  const calls = { getLogs: 0, getTransaction: 0, getBlock: 0 };
  let failures = opts.failLogsTimes ?? 0;
  const client: HistoryClient = {
    getBlockNumber: async () => opts.latest ?? 1_000n,
    getBlock: async ({ blockNumber }) => {
      calls.getBlock++;
      return { timestamp: 1_700_000_000n + blockNumber };
    },
    getLogs: async (args: unknown) => {
      calls.getLogs++;
      if (failures > 0) {
        failures--;
        throw new Error("upstream hiccup");
      }
      // Honour the requested range, so a chunked scan does not hand back the same logs per span.
      const { fromBlock, toBlock } = args as { fromBlock: bigint; toBlock: bigint };
      return opts.logs.filter((l) => l.blockNumber >= fromBlock && l.blockNumber <= toBlock);
    },
    getTransaction: async () => {
      calls.getTransaction++;
      return { input: opts.calldata ?? "0x" };
    },
  };
  return { client, calls };
}

const run = (opts: ClientOpts, salt: Hex = SALT) => {
  const { client, calls } = fakeClient(opts);
  return fetchPositionHistory(client, MANAGER, salt, 0n, 0n).then((h) => ({ h, calls }));
};

describe("fetchPositionHistory — the on-chain fallback", () => {
  it("reads all four event kinds from ONE getLogs", async () => {
    const { h, calls } = await run({
      logs: [
        feesLog(SALT, 41n, 21_904n, 10n),
        reinvestLog(SALT, 11n),
        recenterLog(SALT, 53_400, 75_300, 12n),
        allocatedLog(9n),
      ],
      calldata: allocateCalldata([{ salt: SALT, amount0Desired: 7_274n, amount1Desired: 4_758_831n }]),
    });

    // The whole point of the rewrite: one query, not one per event kind.
    expect(calls.getLogs).toBe(1);
    expect(h.lifetimeFees0).toBe(41n);
    expect(h.lifetimeFees1).toBe(21_904n);
    expect(h.entry).toEqual({ amount0: 7_274n, amount1: 4_758_831n, block: 9n });
    expect(h.events.map((e) => e.kind)).toEqual(["open", "fees", "reinvest", "recenter"]);
    expect(h.truncated).toBe(false);
  });

  it("shows a move on both sides, and counts a move-in leg as the opening basket (task_165)", async () => {
    const moveTx = "0xbb".padEnd(66, "0") as Hex;
    const leg = {
      poolId: ("0x" + "22".repeat(32)) as Hex,
      salt: OTHER_SALT,
      tickLower: -60,
      tickUpper: 60,
      zeroForOne: true,
      swapAmountIn: 0n,
      swapPriceLimit: 0n,
      minAmountOut: 0n,
      amount0Desired: 3_000n,
      amount1Desired: 4_000n,
      minLiquidity: 0n,
    };
    const calldata = encodeFunctionData({ abi: VolatileLPManagerAbi, functionName: "moveLiquidity", args: [SALT, 5n, leg] });
    const logs = [movedLog(SALT, OTHER_SALT, 5n, 20n, moveTx)];

    const from = (await run({ logs, calldata }, SALT)).h;
    expect(from.events).toEqual([
      expect.objectContaining({ kind: "move", direction: "out", counterpartSalt: OTHER_SALT.toLowerCase(), liquidity: 5n }),
    ]);
    expect(from.entry).toBeUndefined(); // the leg belongs to the destination, not to this salt

    const to = (await run({ logs, calldata }, OTHER_SALT)).h;
    expect(to.events.map((e) => e.kind)).toEqual(["open", "move"]);
    expect(to.events[1]).toMatchObject({ direction: "in", counterpartSalt: SALT.toLowerCase() });
    expect(to.entry).toEqual({ amount0: 3_000n, amount1: 4_000n, block: 20n });
  });

  it("keeps Allocated, which carries no salt", async () => {
    // The trap the rewrite had to avoid: passing `args: { salt }` alongside plural events makes viem
    // drop every log whose event has no `salt` input — i.e. all of them — and the entry basket with
    // it. Here Allocated arrives unfiltered and the calldata decode does the attribution.
    const { h } = await run({
      logs: [allocatedLog(9n)],
      calldata: allocateCalldata([{ salt: SALT, amount0Desired: 100n, amount1Desired: 200n }]),
    });
    expect(h.entry).toEqual({ amount0: 100n, amount1: 200n, block: 9n });
    expect(h.events.map((e) => e.kind)).toEqual(["open"]);
  });

  it("ignores another position's events in the same response", async () => {
    // The salt filter moved from the provider to us, so this is the regression test for it.
    const { h } = await run({
      logs: [
        feesLog(OTHER_SALT, 999n, 999n, 10n),
        recenterLog(OTHER_SALT, 1, 2, 11n),
        feesLog(SALT, 41n, 21_904n, 12n),
      ],
    });
    expect(h.lifetimeFees0).toBe(41n);
    expect(h.events).toHaveLength(1);
    expect(h.events[0].fees0).toBe(41n);
  });

  it("sums fees across several collections", async () => {
    const { h } = await run({ logs: [feesLog(SALT, 1n, 10n, 5n), feesLog(SALT, 2n, 20n, 6n)] });
    expect([h.lifetimeFees0, h.lifetimeFees1]).toEqual([3n, 30n]);
  });

  it("sums the entry basket over every allocate leg for this salt, and only this salt", async () => {
    const { h } = await run({
      logs: [allocatedLog(9n)],
      calldata: allocateCalldata([
        { salt: SALT, amount0Desired: 100n, amount1Desired: 200n },
        { salt: OTHER_SALT, amount0Desired: 5_000n, amount1Desired: 5_000n },
        { salt: SALT, amount0Desired: 50n, amount1Desired: 60n },
      ]),
    });
    expect(h.entry).toEqual({ amount0: 150n, amount1: 260n, block: 9n });
  });

  it("has no entry, and no open marker, when nothing allocated for this salt", async () => {
    const { h } = await run({ logs: [feesLog(SALT, 1n, 1n, 5n)] });
    expect(h.entry).toBeUndefined();
    expect(h.events.map((e) => e.kind)).toEqual(["fees"]);
  });

  it("orders the timeline by block", async () => {
    const { h } = await run({
      logs: [recenterLog(SALT, 1, 2, 30n), feesLog(SALT, 1n, 1n, 10n), allocatedLog(5n)],
      calldata: allocateCalldata([{ salt: SALT, amount0Desired: 1n, amount1Desired: 1n }]),
    });
    expect(h.events.map((e) => e.block)).toEqual([5n, 10n, 30n]);
  });

  it("resolves each distinct block's timestamp once", async () => {
    const { h, calls } = await run({
      logs: [feesLog(SALT, 1n, 1n, 10n), reinvestLog(SALT, 10n), recenterLog(SALT, 1, 2, 20n)],
    });
    expect(calls.getBlock).toBe(2); // two distinct blocks, three events
    expect(h.events.map((e) => e.time)).toEqual([1_700_000_010, 1_700_000_010, 1_700_000_020]);
  });

  it("survives a transient failure on a chunked scan without reporting truncated", async () => {
    // scanLogRange retries a span once; a hiccup that clears must not leave the card claiming a
    // capped scan. `latest` is past the chunk size so the scan actually chunks — the short-circuit
    // below has no retry at all.
    const { h } = await run({ latest: 25_000n, failLogsTimes: 1, logs: [feesLog(SALT, 7n, 7n, 10n)] });
    expect(h.lifetimeFees0).toBe(7n);
    expect(h.truncated).toBe(false);
  });

  it("surfaces a failure on a short range instead of rendering an empty history", async () => {
    // A range under one chunk is served by a single query with no retry. That is the right trade:
    // there is nothing partial to show, and an error the card can display beats a silently empty
    // timeline that reads as "this position has done nothing".
    await expect(run({ failLogsTimes: 1, logs: [] })).rejects.toThrow("upstream hiccup");
  });

  it("flags truncated when more allocate txs exist than it will decode", async () => {
    const logs = Array.from({ length: 26 }, (_, i) =>
      allocatedLog(BigInt(i + 1), (`0x${(i + 1).toString(16).padStart(2, "0")}`.padEnd(66, "0")) as Hex),
    );
    const { h } = await run({ logs, calldata: allocateCalldata([{ salt: SALT, amount0Desired: 1n, amount1Desired: 1n }]) });
    expect(h.truncated).toBe(true);
  });
});
