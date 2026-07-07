import type { Address, Hex } from "viem";
import { decodeEventLog, parseAbiItem } from "viem";

// No public operator enumeration on-chain (the list is internal), but OperatorSet is emitted on
// every enable/disable (and on auto-clear at NFT transfer). Fold the logs to the current set.
export const OPERATOR_SET_EVENT = parseAbiItem("event OperatorSet(address indexed operator, bool allowed)");

type LogClient = {
  getBlockNumber(): Promise<bigint>;
  getLogs(args: unknown): Promise<unknown[]>;
};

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

export async function fetchOperators(
  client: LogClient,
  manager: Address,
  opts: { fromBlock?: bigint; chunk?: bigint } = {},
): Promise<Address[]> {
  const latest = await client.getBlockNumber();
  const from = opts.fromBlock ?? 0n;

  const query = (lo: bigint, hi: bigint) =>
    client.getLogs({ address: manager, event: OPERATOR_SET_EVENT, fromBlock: lo, toBlock: hi });

  let logs: unknown[];
  try {
    logs = await query(from, latest);
  } catch {
    logs = [];
    const chunk = opts.chunk ?? 10_000n;
    for (let lo = from; lo <= latest; lo += chunk) {
      const hi = lo + chunk - 1n > latest ? latest : lo + chunk - 1n;
      logs.push(...(await query(lo, hi)));
    }
  }

  // Logs are chronological; the last entry per operator wins.
  const state = new Map<string, { addr: Address; allowed: boolean }>();
  for (const l of logs) {
    const args = decodeOperatorSet(l);
    if (!args) continue;
    const a = args.operator;
    if (a) state.set(a.toLowerCase(), { addr: a, allowed: args.allowed });
  }
  return [...state.values()].filter((v) => v.allowed).map((v) => v.addr);
}
