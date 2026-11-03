import { V4_SUBGRAPH_IDS } from "@config/subgraphs";

// Pool-data sources, in preference order since task_189:
//   1. Uniswap data.v2 DataApiService (entry-gateway.backend-prod.api.uniswap.org, task_222) — what the
//      uniswap.org app reads its pool and token lists from. No key, all mainnets, V4-native, and it
//      reports each pool's own tickSpacing / fee / hooks. See src/lib/data/dataApiV2.ts. It replaced
//      explore.v1 ExploreStats and the interface GraphQL, which Uniswap retired on 2026-11-02 (410 GONE).
//   2. Uniswap V4 *subgraph* (The Graph) — a RESERVE, asked only when the gateway has no answer and
//      THEGRAPH_API_KEY is set (see config/subgraphs.ts). The key went unpaid on 2026-10-22; the
//      plumbing stays so paying again just works.
//
// Discovery runs SERVER-SIDE (the /api/pools/[chainId] route, hourly-cached), so the Graph key never
// reaches the client bundle. "Gateway" below and in the health copy means source 1.

/// Chains the Uniswap data API serves (numeric chainId). Testnets are not served.
export const GATEWAY_CHAINS = new Set<number>([1, 42161, 8453, 130]);

/// Base URL of the data.v2 service; methods are `${DATA_API_BASE}/<Method>` (Connect over HTTP, JSON).
export const DATA_API_BASE = "https://entry-gateway.backend-prod.api.uniswap.org/data.v2.DataApiService";

/// True when *some* discovery source exists for the chain (subgraph id configured OR gateway-served).
/// Client-safe: checks the subgraph *id* (not the keyed URL) so the UI can decide before fetching.
export function hasPoolDiscovery(chainId: number): boolean {
  return !!V4_SUBGRAPH_IDS[chainId] || GATEWAY_CHAINS.has(chainId);
}

/// Hourly refresh window for the discovered-pools cache (seconds).
export const POOLS_REVALIDATE_SECONDS = 3600;

/// Refresh window for the oracle-backed position-history cache (seconds).
///
/// Far shorter than the pools window because this is a user's own position: a recenter or a fee
/// collection should show up on the card within a minute of the transaction, and the underlying
/// indexer polls on a ten-second cycle. Cheap to keep short — one upstream request per manager, not
/// the 183 RPC calls the on-chain scan it replaces would cost.
export const HISTORY_REVALIDATE_SECONDS = 60;
