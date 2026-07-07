import { decodeEventLog, erc20Abi, getAddress, type Address, type Hex } from "viem";

// Shared ERC-20 Transfer-log decoding — extracted from the allocate/withdraw pages, which both fetched
// a receipt and hand-rolled the same "loop logs → decode → filter Transfer → sum per token" logic.

export type Flow = { token: Address; value: bigint };
export type TransferFilter = { from?: Address; to?: Address };

// Minimal structural shape of a viem receipt log (address + data + topics).
type TransferLog = { address: string; data: Hex; topics: readonly Hex[] };

// Sum ERC-20 Transfer value per token for each named filter. Each log is attributed to the FIRST
// filter whose from/to match (an absent field = "any"), so buckets are mutually exclusive — the same
// else-if semantics the pages used. Non-Transfer / non-decodable logs are skipped. Token keys are
// checksummed addresses; values are summed bigints.
export function decodeTransferFlows<K extends string>(
  logs: readonly TransferLog[],
  filters: Record<K, TransferFilter>,
): Record<K, Record<string, bigint>> {
  const entries = Object.entries(filters) as [K, TransferFilter][];
  const out: Record<string, Record<string, bigint>> = {};
  for (const [k] of entries) out[k] = {};
  for (const l of logs) {
    const ev = decodeTransfer(l);
    if (!ev || ev.eventName !== "Transfer") continue;
    const from = ev.args.from.toLowerCase();
    const to = ev.args.to.toLowerCase();
    const value = ev.args.value;
    const token = getAddress(l.address);
    for (const [k, f] of entries) {
      if ((f.from === undefined || f.from.toLowerCase() === from) && (f.to === undefined || f.to.toLowerCase() === to)) {
        out[k][token] = (out[k][token] ?? 0n) + value;
        break;
      }
    }
  }
  return out as Record<K, Record<string, bigint>>;
}

function decodeTransfer(l: TransferLog) {
  try {
    return decodeEventLog({ abi: erc20Abi, eventName: "Transfer", data: l.data, topics: l.topics as [Hex, ...Hex[]] });
  } catch {
    return undefined; // not an ERC-20 Transfer / undecodable
  }
}

// Per-token sums → Flow[] (positive values only).
export function flowsToList(sums: Record<string, bigint>): Flow[] {
  return Object.entries(sums)
    .filter(([, v]) => v > 0n)
    .map(([token, value]) => ({ token: token as Address, value }));
}
