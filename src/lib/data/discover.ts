import { v4SubgraphUrl } from "@config/subgraphs";
import { GATEWAY_CHAINS } from "@config/discovery";
import { fetchHooklessPoolsIndexed, type PoolCandidate } from "./pools";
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

/**
 * How one upstream answered — not just that it was asked. `cache.revalidate.failed` used to record
 * `tried: ["subgraph","explore","topV4"]` and nothing else, and for Base-stable the two gateway
 * surfaces are empty by construction, so the line named three sources and hid the one that failed and
 * how: eighteen "no pools" an hour apart over 13 h, and no way to tell a 5 s timeout from a 502 from
 * `bad indexers` (task_120). `detail` is shaped like the `subgraph:<chain>` probe's — the error name
 * for a thrown DOMException (TimeoutError), the message otherwise, cut to 120 characters.
 */
export type DiscoveryProbeOutcome = {
  source: DiscoveryProbe;
  outcome: "ok" | "empty" | "error";
  ms: number;
  detail?: string;
};

export type DiscoveryResult = {
  source: DiscoverySource;
  pools: PoolCandidate[];
  /** Upstreams actually queried, in order. The wire shape `/api/pools` answers and the UI reads. */
  tried: DiscoveryProbe[];
  /** The same upstreams with their outcomes — for the log, not for the wire. */
  probes: DiscoveryProbeOutcome[];
  /**
   * When the subgraph index last saw the chain (unix seconds), on the subgraph source only. The
   * route's `updatedAt` is when WE took the snapshot; this is when the DATA was true (task_121).
   */
  indexedAt?: number;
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
    console.warn(
      JSON.stringify({
        evt: "discovery.fee.rejected",
        t: Date.now(),
        chainId,
        source,
        dropped,
        kept: kept.length,
        maxFee: MAX_LP_FEE,
        version: process.env.APP_COMMIT || "dev",
      }),
    );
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
  const probes: DiscoveryProbeOutcome[] = [];
  const result = (source: DiscoverySource, pools: PoolCandidate[], indexedAt?: number): DiscoveryResult => ({
    source,
    pools,
    tried: probes.map((p) => p.source),
    probes,
    ...(indexedAt !== undefined ? { indexedAt } : {}),
  });

  // One upstream, timed and judged. Throws exactly what the upstream threw, after recording it — the
  // callers decide whether that ends discovery or moves it on.
  const probe = async (source: DiscoveryProbe, run: () => Promise<PoolCandidate[]>): Promise<PoolCandidate[]> => {
    const started = Date.now();
    try {
      const pools = withoutFeeTraps(chainId, source, await run());
      probes.push({ source, outcome: pools.length > 0 ? "ok" : "empty", ms: Date.now() - started });
      return pools;
    } catch (e) {
      probes.push({ source, outcome: "error", ms: Date.now() - started, detail: probeErrorDetail(e) });
      throw e;
    }
  };

  // Prefer the V4 subgraph (richest data) but fall back to the explore gateway when the subgraph is
  // unhealthy (indexer "too far behind" → throws) or returns nothing. The Graph's decentralized
  // indexers go stale intermittently, so without this fallback discovery hard-errors on those windows.
  if (v4SubgraphUrl(chainId)) {
    try {
      let indexedAt: number | undefined;
      const pools = await probe("subgraph", async () => {
        const r = await fetchHooklessPoolsIndexed(chainId, { stableOnly, first, minTvlUsd });
        indexedAt = r.indexedAt;
        return r.pools;
      });
      if (pools.length > 0 || !gatewayAvailable) return result("subgraph", pools, indexedAt);
    } catch (e) {
      if (!gatewayAvailable) throw e; // no fallback source for this chain
    }
  }
  if (gatewayAvailable) {
    const pools = await probe("explore", () => fetchGatewayPools(chainId, { first, minTvlUsd, stableOnly }));
    if (pools.length > 0) return result("gateway", pools);
    // ExploreStats returned no V4 (its top-N spans all versions; on Base the V4 pools fall below that
    // cutoff). Fall back to the version-native topV4Pools query so Base V4 pools surface here.
    return result("gateway", await probe("topV4", () => fetchTopV4Pools(chainId, { first, minTvlUsd, stableOnly })));
  }
  return result("none", []);
}

/** `TimeoutError` / `subgraph 502` / the first 120 characters of `bad indexers: {…}`. */
function probeErrorDetail(e: unknown): string {
  // Not `instanceof Error`: an aborted fetch throws a DOMException, which does not extend Error in
  // every runtime the suite runs under, and its `name` is the whole point.
  const { name, message } = (e ?? {}) as { name?: unknown; message?: unknown };
  if (typeof name === "string" && name && name !== "Error") return name;
  const compact = typeof message === "string" ? message.replace(/\s+/g, " ").trim() : "";
  return compact.length > 120 ? `${compact.slice(0, 119)}…` : compact || "failed";
}

// Stable/stable-only discovery (the Stable product surface).
export function discoverStablePools(
  chainId: number,
  opts: { first?: number; minTvlUsd?: number } = {},
): Promise<DiscoveryResult> {
  return discoverPools(chainId, { ...opts, stableOnly: true });
}
