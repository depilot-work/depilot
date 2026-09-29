import type { Address, Hex, Log } from "viem";
import { decodeEventLog, isAddressEqual, parseAbiItem, parseEventLogs } from "viem";
import { productFromOracleType, type Product } from "@/lib/product";
import { scanLogRange, type LogClient } from "@/lib/data/logScan";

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

/**
 * The manager a create receipt PROVES was deployed: the factory's own `EnvelopV2Deployment(proxy, …)`.
 *
 * Not the predicted address. The prediction reads `nonce(owner)` live (cached 30 s), anyone may move
 * that nonce (the factory's natspec says so), and the predict query can be refetching at the very
 * moment the receipt lands — so a success screen built on it could copy or open an empty or foreign
 * clone, and funds sent there would be stuck (audit 2026-09 U5). Only a log emitted by the factory
 * counts; a log from any other contract in the same transaction is ignored.
 */
export function createdManagerFromLogs(logs: readonly Log[], factory: Address): Address | undefined {
  return parseEventLogs({ abi: [ENVELOP_DEPLOYMENT_EVENT], logs: logs as Log[] }).find((l) =>
    isAddressEqual(l.address, factory),
  )?.args.proxy;
}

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
  const allow = opts.implFilter?.map((a) => a.toLowerCase());

  // Deliberately no full-range attempt on a wide history: this scan is not topic-filtered to one
  // address, so range-limited RPCs (Base caps eth_getLogs at a 10k-block span) reject it every
  // time, and the failure surfaces as an /api/rpc 500 in the console for nothing. scanLogRange
  // still short-circuits to a single query when the range is small enough to serve.
  const { logs } = await scanLogRange(
    (fromBlock, toBlock) => client.getLogs({ address: factory, event: ENVELOP_DEPLOYMENT_EVENT, fromBlock, toBlock }),
    { from: opts.fromBlock ?? 0n, latest, chunk: opts.chunk },
  );

  return dedupe(
    logs
      .map(decodeDeployment)
      .filter((m): m is DiscoveredManager => !!m && !!m.manager)
      .filter((m) => !allow || (!!m.implementation && allow.includes(m.implementation.toLowerCase()))),
  );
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

function dedupe(items: DiscoveredManager[]): DiscoveredManager[] {
  const seen = new Set<string>();
  return items.filter((m) => {
    const k = m.manager.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
