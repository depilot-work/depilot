import type { Address, Hex } from "viem";
import { decodeEventLog, parseAbiItem } from "viem";
import { ORACLE_TYPE, productFromOracleType, type Product } from "@/lib/product";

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

// Manager discovery via `eth_getLogs` on the universal LPManagerFactory's EnvelopV2Deployment event.
// The real path is a Ponder indexer (PLAN.md step 9); this keeps the HUB working without it.
//
// NB: the event has NO indexed owner (unlike the old StableLPManagerCreated), so we scan ALL
// deployments on the factory and filter to the wallet via ownerOf(1) (filterByCurrentOwner). The
// non-indexed `envelopOracleType` tags the product (3000 stable / 3001 volatile).

export const ENVELOP_DEPLOYMENT_EVENT = parseAbiItem(
  "event EnvelopV2Deployment(address indexed proxy, address indexed implementation, uint256 envelopOracleType)",
);

// `manager` is the only field consumers need; the rest are what the log scan happens to know. They
// are optional because the oracle path (lib/data/envelopOracle.ts) may not report them, and an
// absent value must stay absent rather than be filled with a placeholder.
export type DiscoveredManager = {
  manager: Address;
  implementation?: Address;
  product?: Product;
  blockNumber?: bigint;
};

// The structural client returns raw `unknown` logs; decode each against the event ABI so the
// args ({ proxy, implementation, envelopOracleType }) are typed instead of reached through with `as any`.
type RawDeploymentLog = { data: Hex; topics: [signature: Hex, ...args: Hex[]]; blockNumber: bigint };
function decodeDeployment(l: unknown): DiscoveredManager | undefined {
  try {
    const raw = l as RawDeploymentLog;
    const { args } = decodeEventLog({ abi: [ENVELOP_DEPLOYMENT_EVENT], data: raw.data, topics: raw.topics });
    return {
      manager: args.proxy,
      implementation: args.implementation,
      product: productFromOracleType(args.envelopOracleType),
      blockNumber: raw.blockNumber,
    };
  } catch {
    return undefined;
  }
}

// Scan every EnvelopV2Deployment on the factory (all owners). Ownership is filtered afterwards via
// filterByCurrentOwner. `implFilter`, when given, keeps only clones of the known impls (ignores
// foreign/future implementations cloned through the same factory).
export async function fetchManagers(
  client: LogClient,
  factory: Address,
  opts: { fromBlock?: bigint; chunk?: bigint; implFilter?: readonly Address[] } = {},
): Promise<DiscoveredManager[]> {
  const latest = await client.getBlockNumber();
  const from = opts.fromBlock ?? 0n;
  const chunk = opts.chunk ?? 10_000n;
  const allow = opts.implFilter?.map((a) => a.toLowerCase());

  const collect = (logs: unknown[]) =>
    logs
      .map(decodeDeployment)
      .filter((m): m is DiscoveredManager => !!m && !!m.manager)
      .filter((m) => !allow || (!!m.implementation && allow.includes(m.implementation.toLowerCase())));

  const query = (fromBlock: bigint, toBlock: bigint) =>
    client.getLogs({
      address: factory,
      event: ENVELOP_DEPLOYMENT_EVENT,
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

// Keep only managers the wallet currently holds. Discovery lists every deployment on the factory, so
// re-verify the CURRENT owner via ownerOf(1) and keep only those owned by `owner`. On a read error we
// keep the entry (don't hide a real manager on a transient RPC hiccup); a burned manager reads back the
// dead address and is filtered out cleanly.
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

const ORACLE_TYPE_ABI = [
  { type: "function", name: "ORACLE_TYPE", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
] as const;

// Keep only entries that really are one of our LP managers, by reading the on-chain product tag.
//
// Needed on the oracle path: it answers "wNFT-721 this wallet owns", which is a superset — any other
// Envelop wrap would otherwise render as a manager card and break every read on it. Entries whose
// product the oracle already reported are trusted and skipped; only the unknown ones cost a call, and
// they batch into one multicall. A read that reverts means "not a manager", so it is dropped — the
// opposite of filterByCurrentOwner, where dropping would hide a manager the user really has.
export async function filterToManagers(
  client: ReadClient,
  candidates: DiscoveredManager[],
): Promise<DiscoveredManager[]> {
  if (candidates.length === 0) return candidates;
  const checked = await Promise.all(
    candidates.map(async (m) => {
      if (m.product) return m;
      try {
        const tag = (await client.readContract({
          abi: ORACLE_TYPE_ABI,
          address: m.manager,
          functionName: "ORACLE_TYPE",
        })) as bigint | number;
        const n = BigInt(tag);
        if (n !== ORACLE_TYPE.stable && n !== ORACLE_TYPE.volatile) return null;
        return { ...m, product: productFromOracleType(n) };
      } catch {
        return null; // no ORACLE_TYPE() ⇒ not one of ours
      }
    }),
  );
  return checked.filter((m): m is DiscoveredManager => m !== null);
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
