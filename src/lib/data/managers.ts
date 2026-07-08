import type { Address, Hex } from "viem";
import { decodeEventLog, parseAbiItem } from "viem";

// Structural client type — avoids the viem/wagmi PublicClient generic-union mismatch
// (OP-stack chains widen the block/tx types). We only need these two methods.
type LogClient = {
  getBlockNumber(): Promise<bigint>;
  getLogs(args: unknown): Promise<unknown[]>;
};
type ReadClient = { readContract(args: unknown): Promise<unknown> };

// The manager is a singleton ERC-721; current holder = ownerOf(1).
const OWNER_OF_ABI = [
  {
    type: "function",
    name: "ownerOf",
    stateMutability: "view",
    inputs: [{ name: "tokenId", type: "uint256" }],
    outputs: [{ name: "", type: "address" }],
  },
] as const;
const SINGLETON_TOKEN_ID = 1n;

// Fallback manager discovery via `eth_getLogs` on the factory's StableLPManagerCreated event.
// The real path is a Ponder indexer (PLAN.md step 9); this keeps the HUB working without it.
//
// NB: this lists managers by their INITIAL factory owner (the indexed `owner` topic). Since the
// singleton NFT can be transferred, current ownership is re-verified on the manager page via
// ownerOf(1). Good enough for v1 discovery.

export const STABLELP_CREATED_EVENT = parseAbiItem(
  "event StableLPManagerCreated(address indexed manager, address indexed owner, uint256 nonce)",
);

export type DiscoveredManager = { manager: Address; owner: Address; nonce: bigint; blockNumber: bigint };

// The structural client returns raw `unknown` logs; decode each against the event ABI so the
// args ({ manager, owner, nonce }) are typed instead of reached through with `as any`. The block
// number is a log field (not an arg), read off the same raw log.
type RawCreatedLog = { data: Hex; topics: [signature: Hex, ...args: Hex[]]; blockNumber: bigint };
function decodeCreated(l: unknown): DiscoveredManager | undefined {
  try {
    const raw = l as RawCreatedLog;
    const { args } = decodeEventLog({ abi: [STABLELP_CREATED_EVENT], data: raw.data, topics: raw.topics });
    return { manager: args.manager, owner: args.owner, nonce: args.nonce, blockNumber: raw.blockNumber };
  } catch {
    return undefined;
  }
}

export async function fetchManagersByOwner(
  client: LogClient,
  factory: Address,
  owner: Address,
  opts: { fromBlock?: bigint; chunk?: bigint } = {},
): Promise<DiscoveredManager[]> {
  const latest = await client.getBlockNumber();
  const from = opts.fromBlock ?? 0n;
  const chunk = opts.chunk ?? 10_000n;

  const collect = (logs: unknown[]) =>
    logs.map(decodeCreated).filter((m): m is DiscoveredManager => !!m && !!m.manager && !!m.owner);

  const query = (fromBlock: bigint, toBlock: bigint) =>
    client.getLogs({
      address: factory,
      event: STABLELP_CREATED_EVENT,
      args: { owner },
      fromBlock,
      toBlock,
    });

  // Small range (e.g. a freshly-deployed chain): a single query is enough.
  if (latest <= from || latest - from <= chunk) {
    return dedupe(collect(await query(from, latest)));
  }

  // Wide history: page the whole range in <=chunk spans. We deliberately do NOT attempt a single
  // full-range query first — range-limited RPCs (Base caps eth_getLogs at a 10k-block span) reject
  // it, which surfaces as an /api/rpc 500 in the console and, because the old sequential fallback
  // aborted on the first failing span, an empty manager list. Run the spans with bounded concurrency
  // so a long history stays fast without tripping the RPC's per-second rate limit, and tolerate the
  // odd transient span failure (retry once, then skip that span) so one hiccup can't blank the list.
  const ranges: Array<[bigint, bigint]> = [];
  for (let lo = from; lo <= latest; lo += chunk) {
    ranges.push([lo, lo + chunk - 1n > latest ? latest : lo + chunk - 1n]);
  }
  const runSpan = async ([lo, hi]: [bigint, bigint]): Promise<DiscoveredManager[]> => {
    try {
      return collect(await query(lo, hi));
    } catch {
      try {
        return collect(await query(lo, hi)); // one retry for a transient RPC hiccup
      } catch {
        return []; // give up on this span; keep the rest of the scan alive
      }
    }
  };
  const CONCURRENCY = 6;
  const out: DiscoveredManager[] = [];
  for (let i = 0; i < ranges.length; i += CONCURRENCY) {
    const batch = await Promise.all(ranges.slice(i, i + CONCURRENCY).map(runSpan));
    for (const logs of batch) out.push(...logs);
  }
  return dedupe(out);
}

// Drop managers this wallet no longer holds. Discovery lists by INITIAL factory owner, but the
// singleton NFT can be transferred or retired (burned to a dead address) — so re-verify the CURRENT
// owner via ownerOf(1) and keep only those still owned by `owner`. On a read error we keep the entry
// (don't hide a real manager on a transient RPC hiccup); a burned manager reads back the dead
// address and is filtered out cleanly.
export async function filterByCurrentOwner(
  client: ReadClient,
  managers: DiscoveredManager[],
  owner: Address,
): Promise<DiscoveredManager[]> {
  if (managers.length === 0) return managers;
  const want = owner.toLowerCase();
  const kept = await Promise.all(
    managers.map(async (m) => {
      try {
        const cur = (await client.readContract({
          abi: OWNER_OF_ABI,
          address: m.manager,
          functionName: "ownerOf",
          args: [SINGLETON_TOKEN_ID],
        })) as Address;
        return cur.toLowerCase() === want ? m : null;
      } catch {
        return m; // transient read failure → keep rather than hide
      }
    }),
  );
  return kept.filter((m): m is DiscoveredManager => m !== null);
}

function dedupe(items: DiscoveredManager[]): DiscoveredManager[] {
  const seen = new Set<string>();
  return items.filter((m) => {
    const k = m.manager.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
