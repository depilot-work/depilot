import { v4SubgraphUrl } from "@config/subgraphs";
import { GATEWAY_CHAINS } from "@config/discovery";
import { fetchHooklessPools, type PoolCandidate } from "./pools";
import { fetchGatewayPools } from "./exploreGateway";

// Single server-side entry point for hookless V4 pool discovery. Prefers the V4 subgraph (full data,
// incl. tickSpacing/decimals) and falls back to the Uniswap explore gateway (no API key; covers the
// mainnets whose analytics subgraph is unavailable). `stableOnly` narrows to stable/stable pairs (the
// Stable product); false returns any hookless pair (Volatile). Returns the source so callers / the UI
// can reason about data completeness.

export type DiscoverySource = "subgraph" | "gateway" | "none";
export type DiscoveryResult = { source: DiscoverySource; pools: PoolCandidate[] };

const DEFAULT_FIRST = 50;
const DEFAULT_MIN_TVL_USD = 1_000;

export async function discoverPools(
  chainId: number,
  opts: { first?: number; minTvlUsd?: number; stableOnly?: boolean } = {},
): Promise<DiscoveryResult> {
  const first = opts.first ?? DEFAULT_FIRST;
  const minTvlUsd = opts.minTvlUsd ?? DEFAULT_MIN_TVL_USD;
  const stableOnly = opts.stableOnly ?? true;
  const gatewayAvailable = GATEWAY_CHAINS.has(chainId);

  // Prefer the V4 subgraph (richest data) but fall back to the explore gateway when the subgraph is
  // unhealthy (indexer "too far behind" → throws) or returns nothing. The Graph's decentralized
  // indexers go stale intermittently, so without this fallback discovery hard-errors on those windows.
  if (v4SubgraphUrl(chainId)) {
    try {
      const pools = await fetchHooklessPools(chainId, { stableOnly, first, minTvlUsd });
      if (pools.length > 0 || !gatewayAvailable) return { source: "subgraph", pools };
    } catch (e) {
      if (!gatewayAvailable) throw e; // no fallback source for this chain
    }
  }
  if (gatewayAvailable) {
    const pools = await fetchGatewayPools(chainId, { first, minTvlUsd, stableOnly });
    return { source: "gateway", pools };
  }
  return { source: "none", pools: [] };
}

// Stable/stable-only discovery (the Stable product surface).
export function discoverStablePools(
  chainId: number,
  opts: { first?: number; minTvlUsd?: number } = {},
): Promise<DiscoveryResult> {
  return discoverPools(chainId, { ...opts, stableOnly: true });
}
