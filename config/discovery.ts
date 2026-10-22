import { V4_SUBGRAPH_IDS } from "@config/subgraphs";

// Pool-data sources, in preference order since task_189:
//   1. Uniswap *explore gateway* (interface.gateway.uniswap.org) — the same source the uniswap.org
//      "Explore › Pools" page uses. No API key, covers all mainnets. ExploreStats caps at the top
//      ~100 pools/chain and omits tickSpacing (recovered from the poolId — see
//      src/lib/data/exploreGateway.ts); the GraphQL `topV4Pools` and per-pool `v4Pool` queries fill in.
//   2. Uniswap V4 *subgraph* (The Graph) — a RESERVE, asked only when the gateway has no answer and
//      THEGRAPH_API_KEY is set (see config/subgraphs.ts). The key went unpaid on 2026-10-22; the
//      plumbing stays so paying again just works.
//
// Discovery runs SERVER-SIDE (the /api/pools/[chainId] route, hourly-cached), so neither the Graph
// key nor the gateway headers ever reach the client bundle.

/// Chains the explore gateway serves (numeric chainId). Testnets are not served.
export const GATEWAY_CHAINS = new Set<number>([1, 42161, 8453, 130]);

const EXPLORE_BASE =
  "https://interface.gateway.uniswap.org/v2/uniswap.explore.v1.ExploreStatsService/ExploreStats";

/// Build the explore-gateway ExploreStats URL for a chain, or null if unsupported.
export function exploreStatsUrl(chainId: number): string | null {
  if (!GATEWAY_CHAINS.has(chainId)) return null;
  const message = encodeURIComponent(JSON.stringify({ chainId: String(chainId) }));
  return `${EXPLORE_BASE}?connect=v1&encoding=json&message=${message}`;
}

/// Uniswap interface GraphQL endpoint (same host as ExploreStats, same headers, no key). Its
/// `topV4Pools(chain, first)` query is *version-native* (returns only V4), unlike ExploreStats which
/// returns the global top-N across V2/V3/V4 and therefore omits V4 entirely on chains whose V4 TVL is
/// below that cutoff (observed: Base returns 0 V4). Used as the discovery fallback there.
export const EXPLORE_GRAPHQL = "https://interface.gateway.uniswap.org/v1/graphql";

/// chainId → Uniswap GraphQL `Chain!` enum, for the `topV4Pools` query.
export const GATEWAY_CHAIN_ENUM: Record<number, string> = {
  1: "ETHEREUM",
  42161: "ARBITRUM",
  8453: "BASE",
  130: "UNICHAIN",
};

/// Headers the gateway requires (it 400/403s plain clients). No secret — just app identification.
export const EXPLORE_HEADERS: Record<string, string> = {
  "x-request-source": "uniswap-web",
  origin: "https://app.uniswap.org",
  "user-agent":
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36",
  accept: "application/json",
};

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
