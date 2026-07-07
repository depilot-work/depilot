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

  try {
    // Address + indexed-topic filtered queries are cheap; most RPCs serve them over the full range.
    return dedupe(collect(await query(from, latest)));
  } catch {
    // Range-limited RPC: page in chunks (default 10k blocks).
    const chunk = opts.chunk ?? 10_000n;
    const out: DiscoveredManager[] = [];
    for (let lo = from; lo <= latest; lo += chunk) {
      const hi = lo + chunk - 1n > latest ? latest : lo + chunk - 1n;
      out.push(...collect(await query(lo, hi)));
    }
    return dedupe(out);
  }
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
