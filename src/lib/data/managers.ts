import type { Address } from "viem";
import { parseAbiItem } from "viem";

// Structural client type — avoids the viem/wagmi PublicClient generic-union mismatch
// (OP-stack chains widen the block/tx types). We only need these two methods.
type LogClient = {
  getBlockNumber(): Promise<bigint>;
  getLogs(args: unknown): Promise<unknown[]>;
};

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

export async function fetchManagersByOwner(
  client: LogClient,
  factory: Address,
  owner: Address,
  opts: { fromBlock?: bigint; chunk?: bigint } = {},
): Promise<DiscoveredManager[]> {
  const latest = await client.getBlockNumber();
  const from = opts.fromBlock ?? 0n;

  const collect = (logs: unknown[]) =>
    logs
      .map((l) => ({
        manager: (l as any).args.manager as Address,
        owner: (l as any).args.owner as Address,
        nonce: (l as any).args.nonce as bigint,
        blockNumber: (l as any).blockNumber as bigint,
      }))
      .filter((m) => m.manager && m.owner);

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

function dedupe(items: DiscoveredManager[]): DiscoveredManager[] {
  const seen = new Set<string>();
  return items.filter((m) => {
    const k = m.manager.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
