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

/**
 * The highest LP fee a listed pool may charge, in PoolKey units (hundredths of a bip; 1 000 000 is
 * 100 %). V4 lets anyone open a pool at any fee up to `LPFeeLibrary.MAX_LP_FEE`, and people do:
 * ETH/CMETH on Ethereum at 999870 (99.987 %) with $67M TVL led the volatile shelf, four USDe/USDC
 * pools on Base at 750000–879900 sat on the STABLE shelf, one of them with a 748 % 24h APR — a
 * single ~$70 swap of which the pool kept $59, annualised over $2.9k of TVL (task_119). Discovery
 * had a floor and a ceiling on TVL and nothing on the fee.
 *
 * 10 % cuts all eleven observed traps (≥ 200000) with no real tier anywhere near it: genuine tiers
 * are ≤ 10000 (1 %), the Base meme pools sit at 20000–30000 (2–3 %). Dynamic-fee pools are hooked
 * and never reach the hookless shelf, so the flag bit is not a concern here.
 */
export const MAX_LP_FEE = 100_000;

/** Drop the fee traps, and count them where the duty reads `discovery.poolkey.unresolved`. */
function withoutFeeTraps(chainId: number, source: DiscoveryProbe, pools: PoolCandidate[]): PoolCandidate[] {
  const kept = pools.filter((p) => p.fee <= MAX_LP_FEE);
  const dropped = pools.length - kept.length;
  if (dropped > 0) {
    console.warn(JSON.stringify({ evt: "discovery.fee.rejected", chainId, source, dropped, kept: kept.length, maxFee: MAX_LP_FEE }));
  }
  return kept;
}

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
      const pools = withoutFeeTraps(chainId, "subgraph", await fetchHooklessPools(chainId, { stableOnly, first, minTvlUsd }));
      if (pools.length > 0 || !gatewayAvailable) return { source: "subgraph", pools, tried };
    } catch (e) {
      if (!gatewayAvailable) throw e; // no fallback source for this chain
    }
  }
  if (gatewayAvailable) {
    tried.push("explore");
    const pools = withoutFeeTraps(chainId, "explore", await fetchGatewayPools(chainId, { first, minTvlUsd, stableOnly }));
    if (pools.length > 0) return { source: "gateway", pools, tried };
    // ExploreStats returned no V4 (its top-N spans all versions; on Base the V4 pools fall below that
    // cutoff). Fall back to the version-native topV4Pools query so Base V4 pools surface here.
    tried.push("topV4");
    return {
      source: "gateway",
      pools: withoutFeeTraps(chainId, "topV4", await fetchTopV4Pools(chainId, { first, minTvlUsd, stableOnly })),
      tried,
    };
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
