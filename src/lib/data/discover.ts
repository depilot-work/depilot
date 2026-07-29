import { v4SubgraphUrl } from "@config/subgraphs";
import { GATEWAY_CHAINS } from "@config/discovery";
import { fetchHooklessPools, type PoolCandidate } from "./pools";
import { fetchGatewayPools, fetchTopV4Pools } from "./exploreGateway";

// Single server-side entry point for hookless V4 pool discovery. Prefers the V4 subgraph (full data,
// incl. tickSpacing/decimals) and falls back to the Uniswap explore gateway (no API key; covers the
// mainnets whose analytics subgraph is unavailable). `stableOnly` narrows to stable/stable pairs (the
// Stable product); false returns any hookless pair (Volatile). Returns the source so callers / the UI
// can reason about data completeness.
//
// The explore gateway has two surfaces: ExploreStats (top-N across ALL protocol versions) and the
// GraphQL `topV4Pools` (V4-only). We prefer ExploreStats (it also carries volume → fee APR) but fall
// back to topV4Pools when it yields no V4 — the case on Base, whose V4 pools sit below ExploreStats'
// cross-version TVL cutoff so it returns 0 V4. See src/lib/data/exploreGateway.ts.

export type DiscoverySource = "subgraph" | "gateway" | "none";

// The individual upstreams, so a "nothing found" answer can name where we actually looked instead of
// leaving the user to guess whether the chain is unsupported, the app is broken, or the pools really
// are not there. Base is the live example: ExploreStats returns no V4 for it and the V4-native
// fallback answers null, so the honest message is "we asked both of these, they came back empty".
export type DiscoveryProbe = "subgraph" | "explore" | "topV4";

export type DiscoveryResult = {
  source: DiscoverySource;
  pools: PoolCandidate[];
  /** Upstreams actually queried, in order. */
  tried: DiscoveryProbe[];
};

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
  const tried: DiscoveryProbe[] = [];

  // Prefer the V4 subgraph (richest data) but fall back to the explore gateway when the subgraph is
  // unhealthy (indexer "too far behind" → throws) or returns nothing. The Graph's decentralized
  // indexers go stale intermittently, so without this fallback discovery hard-errors on those windows.
  if (v4SubgraphUrl(chainId)) {
    tried.push("subgraph");
    try {
      const pools = await fetchHooklessPools(chainId, { stableOnly, first, minTvlUsd });
      if (pools.length > 0 || !gatewayAvailable) return { source: "subgraph", pools, tried };
    } catch (e) {
      if (!gatewayAvailable) throw e; // no fallback source for this chain
    }
  }
  if (gatewayAvailable) {
    tried.push("explore");
    const pools = await fetchGatewayPools(chainId, { first, minTvlUsd, stableOnly });
    if (pools.length > 0) return { source: "gateway", pools, tried };
    // ExploreStats returned no V4 (its top-N spans all versions; on Base the V4 pools fall below that
    // cutoff). Fall back to the version-native topV4Pools query so Base V4 pools surface here.
    tried.push("topV4");
    return { source: "gateway", pools: await fetchTopV4Pools(chainId, { first, minTvlUsd, stableOnly }), tried };
  }
  return { source: "none", pools: [], tried };
}

// Stable/stable-only discovery (the Stable product surface).
export function discoverStablePools(
  chainId: number,
  opts: { first?: number; minTvlUsd?: number } = {},
): Promise<DiscoveryResult> {
  return discoverPools(chainId, { ...opts, stableOnly: true });
}
