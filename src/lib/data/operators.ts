import type { Address } from "viem";
import { parseAbiItem } from "viem";

// No public operator enumeration on-chain (the list is internal), but OperatorSet is emitted on
// every enable/disable (and on auto-clear at NFT transfer). Fold the logs to the current set.
export const OPERATOR_SET_EVENT = parseAbiItem("event OperatorSet(address indexed operator, bool allowed)");

type LogClient = {
  getBlockNumber(): Promise<bigint>;
  getLogs(args: unknown): Promise<unknown[]>;
};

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
    const a = (l as any).args.operator as Address;
    const allowed = (l as any).args.allowed as boolean;
    if (a) state.set(a.toLowerCase(), { addr: a, allowed });
  }
  return [...state.values()].filter((v) => v.allowed).map((v) => v.addr);
}
