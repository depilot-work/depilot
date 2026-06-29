import { V4_SUBGRAPH_IDS } from "@config/subgraphs";

// Pool-discovery sources, in preference order:
//   1. Uniswap V4 *subgraph* (The Graph) — full data incl. tickSpacing/decimals; only a few chains
//      have a healthy analytics indexer (see config/subgraphs.ts). Needs THEGRAPH_API_KEY.
//   2. Uniswap *explore gateway* (interface.gateway.uniswap.org, Connect-RPC) — the same source the
//      uniswap.org "Explore › Pools" page uses. No API key, covers all mainnets, but caps at the
//      top ~100 V4 pools/chain and omits tickSpacing (we recover it from the poolId — see
//      src/lib/data/exploreGateway.ts). Used where no subgraph is available.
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
