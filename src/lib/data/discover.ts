import { v4SubgraphUrl } from "@config/subgraphs";
import { GATEWAY_CHAINS } from "@config/discovery";
import { tokenPricesUsd } from "@/lib/server/tokenPrices";
import { fetchHooklessPoolsIndexed, fetchNegativeTvlPoolIds, isV4PoolId, MAX_LP_FEE, type PoolCandidate, type TvlRejection } from "./pools";
import { fetchGatewayPools, fetchGatewayPoolStats, fetchTopV4Pools, gatewayCandidates, type GatewayPoolStat } from "./exploreGateway";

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
  /**
   * Set when the subgraph shelf went out without its gateway backfill because the gateway did not
   * answer in time — the reason, shaped like a probe's `detail`. The route then carries the backfilled
   * rows of its last good snapshot over (task_157). Off the wire, like `probes`.
   */
  backfillFailed?: string;
};

export const DEFAULT_FIRST = 50;
const DEFAULT_MIN_TVL_USD = 1_000;

// MAX_LP_FEE lives in pools.ts since task_126 — the subgraph query filters on it too.
export { MAX_LP_FEE };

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
  const result = (source: DiscoverySource, pools: PoolCandidate[], indexedAt?: number, backfillFailed?: string): DiscoveryResult => ({
    source,
    pools,
    tried: probes.map((p) => p.source),
    probes,
    ...(indexedAt !== undefined ? { indexedAt } : {}),
    ...(backfillFailed !== undefined ? { backfillFailed } : {}),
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
      let backfillFailed: string | undefined;
      const pools = await probe("subgraph", async () => {
        // Started together: the price map is needed once the rows are in, the gateway list only for
        // the backfill. The empty catches only mark them handled for the case where the subgraph
        // throws first; both are awaited below and their failures handled there.
        const prices = tokenPricesUsd(chainId);
        prices.catch(() => {});
        const gateway = gatewayAvailable ? fetchGatewayPoolStats(chainId) : undefined;
        gateway?.catch(() => {});
        const r = await fetchHooklessPoolsIndexed(chainId, { stableOnly, first, minTvlUsd, prices });
        indexedAt = r.indexedAt;
        const { pools: backfill, failed } = await negativeTvlBackfill(chainId, r.pools, r.rejected, gateway, { minTvlUsd, stableOnly });
        backfillFailed = failed;
        const pools = [...r.pools, ...backfill].sort((a, b) => (b.tvlUsd ?? 0) - (a.tvlUsd ?? 0)).slice(0, first);
        logTvlRejected(chainId, r.rejected, backfill, pools.length);
        return pools;
      });
      if (pools.length > 0 || !gatewayAvailable) return result("subgraph", pools, indexedAt, backfillFailed);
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

/**
 * How long the shelf waits for the gateway list once its own rows are in. The list was requested
 * together with the subgraph's, so this is on top of that: ExploreStats is a 7.7 MB answer on
 * Ethereum, ~1 s on a good hour and ten on a bad one, and the backfill must not turn a healthy
 * subgraph shelf into a TimeoutError. Past the budget the shelf goes without the backfill, and says so.
 */
const BACKFILL_WAIT_MS = 3_000;

function withinBudget<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new DOMException(`no answer in ${ms} ms`, "TimeoutError")), ms);
  });
  return Promise.race([p, expired]).finally(() => clearTimeout(timer));
}

/**
 * The pools the subgraph holds with a negative token balance, from the gateway (task_126). On
 * Ethereum these are the largest stable pools of the chain — USDT/USDS $50M, USDC/USDT 10 and 8,
 * DAI/USDT 68 — and the ETH/USDC 500 pool, whose ETH balance is −5630 in the index. Our valuation
 * rejects them, and the negative ones below the window are never even read (the index orders them
 * last), so they are asked about by id: every gateway pool missing from the shelf. The gateway row
 * carries its own TVL and a key verified against the poolId (task_105) — the same row the fallback
 * would show. On any failure the shelf goes without them and `failed` says why; `discovery.tvl.rejected`
 * still names them, and the route carries the last snapshot's backfilled rows over (task_157).
 */
async function negativeTvlBackfill(
  chainId: number,
  shelf: PoolCandidate[],
  rejected: TvlRejection[],
  gateway: Promise<GatewayPoolStat[]> | undefined,
  opts: { minTvlUsd: number; stableOnly: boolean },
): Promise<{ pools: PoolCandidate[]; failed?: string }> {
  if (!gateway) return { pools: [] };
  const lc = (id: string | undefined) => (id ?? "").toLowerCase();
  const onShelf = new Set(shelf.map((p) => lc(p.poolId)));
  const judged = new Map(rejected.map((r) => [lc(r.poolId), r.reason]));
  try {
    const stats = await withinBudget(gateway, BACKFILL_WAIT_MS);
    // Ids first, keys later: recovering a key costs ~180 keccaks, and only the backfilled few need one.
    const ids = stats
      .filter((p) => p.protocolVersion === "V4" && isV4PoolId(p.id) && !p.hook?.address && !onShelf.has(lc(p.id)))
      .map((p) => lc(p.id));
    const negative = await fetchNegativeTvlPoolIds(chainId, ids.filter((id) => !judged.has(id)));
    const wanted = new Set(ids.filter((id) => judged.get(id) === "negative" || negative.has(id)));
    if (wanted.size === 0) return { pools: [] };
    return { pools: await gatewayCandidates(chainId, stats, { ...opts, onlyIds: wanted }) };
  } catch (e) {
    const failed = probeErrorDetail(e);
    console.warn(
      JSON.stringify({
        evt: "discovery.tvl.backfill.failed",
        t: Date.now(),
        chainId,
        reason: failed,
        version: process.env.APP_COMMIT || "dev",
      }),
    );
    return { pools: [], failed };
  }
}

/**
 * The shelf of a cycle whose backfill failed, with the backfilled rows of the last good snapshot put
 * back (task_157). On Ethereum 7 of the 9 stable rows are backfill: one gateway timeout used to cache a
 * 2-row shelf for the whole hour and overwrite the cushion with it. Only rows the previous snapshot
 * got from the gateway on a SUBGRAPH shelf are carried — a whole gateway-fallback shelf is a different
 * answer, not a backfill — and only pools this shelf does not already hold. Their TVL is a cycle old,
 * which is better than the pool not being there.
 */
export function carryBackfill(
  pools: PoolCandidate[],
  previous: { source: DiscoverySource; pools: PoolCandidate[] } | undefined,
  first: number = DEFAULT_FIRST,
): { pools: PoolCandidate[]; carried: number } {
  if (!previous || previous.source !== "subgraph") return { pools, carried: 0 };
  const lc = (id: string | undefined) => (id ?? "").toLowerCase();
  const onShelf = new Set(pools.map((p) => lc(p.poolId)));
  const carried = previous.pools.filter((p) => p.source === "gateway" && p.poolId && !onShelf.has(lc(p.poolId)));
  if (carried.length === 0) return { pools, carried: 0 };
  const merged = [...pools, ...carried].sort((a, b) => (b.tvlUsd ?? 0) - (a.tvlUsd ?? 0)).slice(0, first);
  return { pools: merged, carried: merged.filter((p) => carried.includes(p)).length };
}

/**
 * How long a subgraph shelf may stand in for a poorer gateway one (task_164). Long enough to bridge the
 * hours Base's indexer spends past the window budget — 10-08 it missed 22–26 of the day's cycles and
 * the stable shelf went out as 2 gateway pairs instead of 8 — short enough that a pair that really left
 * the index does not outlive a working day on the shelf.
 */
export const SUBGRAPH_CARRY_MAX_AGE_MS = 6 * 60 * 60 * 1000;

/**
 * The last subgraph shelf, when this cycle's gateway stand-in is poorer than it (task_164).
 *
 * The gateway is a fallback, not a peer: for stable pairs it lists 2 pools on Base where the subgraph
 * holds 8, 6 on Arbitrum where it holds 11. Caching that for the hour every time the subgraph misses
 * its budget made the create flow flap between the two shelves. The previous subgraph answer is a
 * better answer than the gateway's until it is {@link SUBGRAPH_CARRY_MAX_AGE_MS} old, measured from
 * when the subgraph last actually answered (`carriedFrom`, set on the first carry and kept on the
 * next ones), not from the last time it was carried. Returns undefined when the fresh shelf should go.
 */
export function carrySubgraph<T extends { source: DiscoverySource; pools: PoolCandidate[]; updatedAt: number; carriedFrom?: number }>(
  fresh: { source: DiscoverySource; pools: PoolCandidate[] },
  previous: T | undefined,
  now: number,
  maxAgeMs: number = SUBGRAPH_CARRY_MAX_AGE_MS,
): (T & { carriedFrom: number }) | undefined {
  if (fresh.source !== "gateway" || !previous || previous.source !== "subgraph") return undefined;
  if (previous.pools.length <= fresh.pools.length) return undefined;
  const answeredAt = previous.carriedFrom ?? previous.updatedAt;
  if (now - answeredAt > maxAgeMs) return undefined;
  return { ...previous, carriedFrom: answeredAt };
}

/**
 * One `discovery.tvl.rejected` line per reason, shaped like `discovery.fee.rejected`: what the shelf
 * did not show and why. `pools` names the first few, highest in the index's own order, so the duty
 * can tell "a thin meme pool" from "USDT/USDS". For `negative`, `backfilled` counts the ones the
 * gateway put back — outside the window too, which is why it can exceed `dropped`.
 */
const REJECTED_NAMED = 10;
function logTvlRejected(chainId: number, rejected: TvlRejection[], backfill: PoolCandidate[], kept: number) {
  for (const reason of ["unpriced", "negative"] as const) {
    const rows = rejected.filter((r) => r.reason === reason);
    const backfilled = reason === "negative" ? backfill.length : 0;
    if (rows.length === 0 && backfilled === 0) continue;
    console.warn(
      JSON.stringify({
        evt: "discovery.tvl.rejected",
        t: Date.now(),
        chainId,
        source: "subgraph",
        reason,
        dropped: rows.length,
        kept,
        ...(reason === "negative" ? { backfilled, backfilledPools: backfill.map((p) => `${p.symbol0}/${p.symbol1} ${p.poolId}`) } : {}),
        pools: rows.slice(0, REJECTED_NAMED).map((r) => `${r.symbol0}/${r.symbol1} ${r.poolId}`),
        version: process.env.APP_COMMIT || "dev",
      }),
    );
  }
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
