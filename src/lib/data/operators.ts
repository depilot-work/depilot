import type { Address, Hex } from "viem";
import { decodeEventLog, parseAbiItem } from "viem";
import { scanLogRange, type LogClient } from "@/lib/data/logScan";

// No public operator enumeration on-chain (the list is internal), but OperatorSet is emitted on
// every enable/disable (and on auto-clear at NFT transfer). Fold the logs to the current set.
export const OPERATOR_SET_EVENT = parseAbiItem("event OperatorSet(address indexed operator, bool allowed)");

// The structural client returns raw `unknown` logs; decode each against the event ABI so `.args`
// is typed ({ operator, allowed }) instead of an `as any` reach-through.
type RawLog = { data: Hex; topics: [signature: Hex, ...args: Hex[]] };
function decodeOperatorSet(l: unknown) {
  try {
    const { data, topics } = l as RawLog;
    return decodeEventLog({ abi: [OPERATOR_SET_EVENT], data, topics }).args;
  } catch {
    return undefined;
  }
}

export type OperatorSetResult = {
  operators: Address[];
  /**
   * Part of the range was not read, so this list may be wrong — and wrong in the dangerous direction.
   *
   * The fold is last-write-wins over the whole history. A dropped span containing
   * `OperatorSet(op, false)` leaves the earlier `OperatorSet(op, true)` as the last word, so a
   * **revoked operator is reported as still active**. Spans get dropped when a provider throttles us
   * (a span that fails twice is skipped rather than aborting the scan — deliberate, so one hiccup
   * cannot blank the list), which is precisely the condition an operator screen gets used in.
   *
   * Callers must surface this. It is the difference between "these are the operators" and "these are
   * the operators I was able to see".
   */
  truncated: boolean;
};

export async function fetchOperators(
  client: LogClient,
  manager: Address,
  opts: { fromBlock?: bigint; chunk?: bigint } = {},
): Promise<OperatorSetResult> {
  const latest = await client.getBlockNumber();

  // Topic-filtered on a single manager, so most providers will serve the whole range in one query;
  // chunking is the fallback for the range-limited ones (Base caps the span at 10k blocks).
  const { logs, truncated } = await scanLogRange(
    (lo, hi) => client.getLogs({ address: manager, event: OPERATOR_SET_EVENT, fromBlock: lo, toBlock: hi }),
    { from: opts.fromBlock ?? 0n, latest, chunk: opts.chunk, tryFullRange: true },
  );

  // Logs are chronological; the last entry per operator wins.
  const state = new Map<string, { addr: Address; allowed: boolean }>();
  for (const l of logs) {
    const args = decodeOperatorSet(l);
    if (!args) continue;
    const a = args.operator;
    if (a) state.set(a.toLowerCase(), { addr: a, allowed: args.allowed });
  }
  return { operators: [...state.values()].filter((v) => v.allowed).map((v) => v.addr), truncated };
}
