import { v4SubgraphUrl } from "@config/subgraphs";
import { GATEWAY_CHAINS } from "@config/discovery";
import { fetchHooklessPools, type PoolCandidate } from "./pools";
import { fetchGatewayStablePools } from "./exploreGateway";

// Single server-side entry point for hookless stable/stable V4 pool discovery. Prefers the V4
// subgraph (full data, incl. tickSpacing/decimals) and falls back to the Uniswap explore gateway
// (no API key; covers the mainnets whose analytics subgraph is unavailable). Returns the source so
// callers / the UI can reason about data completeness.

export type DiscoverySource = "subgraph" | "gateway" | "none";
export type DiscoveryResult = { source: DiscoverySource; pools: PoolCandidate[] };

const DEFAULT_FIRST = 50;
const DEFAULT_MIN_TVL_USD = 1_000;

export async function discoverStablePools(
  chainId: number,
  opts: { first?: number; minTvlUsd?: number } = {},
): Promise<DiscoveryResult> {
  const first = opts.first ?? DEFAULT_FIRST;
  const minTvlUsd = opts.minTvlUsd ?? DEFAULT_MIN_TVL_USD;

  if (v4SubgraphUrl(chainId)) {
    const pools = await fetchHooklessPools(chainId, { stableOnly: true, first, minTvlUsd });
    return { source: "subgraph", pools };
  }
  if (GATEWAY_CHAINS.has(chainId)) {
    const pools = await fetchGatewayStablePools(chainId, { first, minTvlUsd });
    return { source: "gateway", pools };
  }
  return { source: "none", pools: [] };
}
