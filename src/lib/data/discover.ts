import { v4SubgraphUrl } from "@config/subgraphs";
import { GATEWAY_CHAINS } from "@config/discovery";
import { knownStablePools } from "@config/knownPools";
import { canReadPoolState, loadPoolStateRpc } from "@/lib/server/poolStateRpc";
import { poolIdOf } from "@/lib/planner/allocate";
import { tokenPricesUsd } from "@/lib/server/tokenPrices";
import { fetchHooklessPoolsIndexed, MAX_LP_FEE, type PoolCandidate, type TvlRejection } from "./pools";
import { fetchGatewayPools, fetchTopV4Pools } from "./exploreGateway";

// Single server-side entry point for hookless V4 pool discovery. Since task_189 the Uniswap explore
// gateway is the PRIMARY source and the V4 subgraph (The Graph) a reserve, asked only when the gateway
// has no answer and only when a key is configured: the Graph key stopped being paid for on 2026-10-22
// ("payment required" on all four chains), and the owner's call was to keep the Graph plumbing so
// paying again later just works, not to depend on it. `stableOnly` narrows to stable/stable pairs (the
// Stable product); false returns any hookless pair (Volatile). Returns the source so callers / the UI
// can reason about data completeness.
//
// The explore gateway has two surfaces: ExploreStats (top-N across ALL protocol versions) and the
// GraphQL `topV4Pools` (V4-only). ExploreStats first (it also carries volume → fee APR), topV4Pools
// when it yields no V4 — Base, at times, whose V4 pools sat below ExploreStats' cross-version TVL
// cutoff. See src/lib/data/exploreGateway.ts.
//
// Between the gateway and the reserve sits a third, local source (task_195): for the Stable product, a
// short list of known pools per chain (config/knownPools.ts), each confirmed live through StateView.
// Base needs it: its stable pools are under ExploreStats' cutoff, `topV4Pools` answers `Forbidden`,
// and the reserve is unpaid. It carries no TVL or APR: on-chain, a V4 pool has active liquidity but
// no balance of its own.

export type DiscoverySource = "subgraph" | "gateway" | "onchain" | "none";

// The individual upstreams, so a "nothing found" answer can name where we actually looked instead of
// leaving the user to guess whether the chain is unsupported, the app is broken, or the pools really
// are not there. Base is the live example: ExploreStats returns no V4 for it and the V4-native
// fallback answers null, so the honest message is "we asked both of these, they came back empty".
export type DiscoveryProbe = "subgraph" | "explore" | "topV4" | "onchain";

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
   * The gateway snapshot's own clock (epoch ms), on the ExploreStats source only — the gateway's
   * counterpart of `indexedAt` (task_218). Arbitrum's snapshot stood at 2026-10-20 09:11Z for days
   * while `updatedAt` said "15 minutes ago".
   */
  dataAt?: number;
  /** `dataAt` is older than GATEWAY_STALE_MS: every row's APR is withheld (`aprStale`). */
  aprStale?: boolean;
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

  // The gateway first: ExploreStats, then the version-native topV4Pools.
  let gatewayError: unknown;
  if (gatewayAvailable) {
    try {
      const pools = await probe("explore", () => fetchGatewayPools(chainId, { first, minTvlUsd, stableOnly }));
      if (pools.length > 0) {
        // One snapshot, one clock: every row carries the same `dataAt` (gatewayCandidates).
        const dataAt = pools.reduce<number | undefined>((m, p) => (p.dataAt !== undefined && (m === undefined || p.dataAt > m) ? p.dataAt : m), undefined);
        return {
          ...result("gateway", pools),
          ...(dataAt !== undefined ? { dataAt } : {}),
          ...(pools.some((p) => p.aprStale) ? { aprStale: true } : {}),
        };
      }
    } catch (e) {
      gatewayError = e;
    }
    // ExploreStats returned no V4 (its top-N spans all versions) or failed: the version-native
    // topV4Pools query. It never throws — an upstream error is an empty answer there.
    const top = await probe("topV4", () => fetchTopV4Pools(chainId, { first, minTvlUsd, stableOnly }));
    if (top.length > 0) return result("gateway", top);
  }

  // Known pools, confirmed live on-chain (task_195). Only for the Stable shelf and only where the
  // server can read the chain. An RPC failure moves on to the reserve, like a gateway error does.
  if (stableOnly && knownStablePools(chainId).length > 0 && canReadPoolState(chainId)) {
    try {
      const pools = await probe("onchain", () => liveKnownPools(chainId));
      if (pools.length > 0) return result("onchain", pools.slice(0, first));
    } catch {
      // recorded in `probes`; the reserve is next
    }
  }

  // The reserve: the subgraph, only when the gateway had nothing and a key is configured. A Graph
  // that answers "payment required" costs one failed request per discovery cycle (hourly), and the
  // probe's outcome says so in the log line instead of a silent fall-through.
  //
  // The negative-TVL backfill of task_126/157 went with the reversal: it put back, from the gateway,
  // the pools the index books with a negative balance — and the reserve is only ever asked when the
  // gateway has nothing to put back.
  if (v4SubgraphUrl(chainId)) {
    try {
      let indexedAt: number | undefined;
      const pools = await probe("subgraph", async () => {
        const prices = tokenPricesUsd(chainId);
        prices.catch(() => {});
        const r = await fetchHooklessPoolsIndexed(chainId, { stableOnly, first, minTvlUsd, prices });
        indexedAt = r.indexedAt;
        logTvlRejected(chainId, r.rejected, r.pools.length);
        return r.pools;
      });
      if (pools.length > 0 || !gatewayAvailable) return result("subgraph", pools, indexedAt);
    } catch (e) {
      // Nothing answered. Report the PRIMARY's failure when it had one — that is the outage that
      // matters; the reserve failing is its normal state while the key is unpaid.
      if (gatewayError !== undefined) throw gatewayError;
      if (!gatewayAvailable) throw e;
    }
  }
  if (gatewayError !== undefined) throw gatewayError;
  return result(gatewayAvailable ? "gateway" : "none", []);
}

/**
 * The chain's known stable pools that StateView reports initialised with active liquidity, in the
 * list's own order. One failed read fails the whole probe: a half-read list would quietly drop pools.
 */
async function liveKnownPools(chainId: number): Promise<PoolCandidate[]> {
  const known = knownStablePools(chainId);
  const ids = known.map((k) => poolIdOf({ ...k, hooks: ZERO_HOOKS }));
  const states = await Promise.all(ids.map((id) => loadPoolStateRpc(chainId, id)));
  return known.flatMap((k, i) => {
    const st = states[i];
    if (!st || st.liquidity === 0n) return [];
    return [{ poolId: ids[i], ...k, hooks: ZERO_HOOKS, source: "onchain" as const }];
  });
}

const ZERO_HOOKS = "0x0000000000000000000000000000000000000000" as const;

/**
 * One `discovery.tvl.rejected` line per reason, shaped like `discovery.fee.rejected`: what the shelf
 * did not show and why. `pools` names the first few, highest in the index's own order, so the duty
 * can tell "a thin meme pool" from "USDT/USDS".
 */
const REJECTED_NAMED = 10;
function logTvlRejected(chainId: number, rejected: TvlRejection[], kept: number) {
  for (const reason of ["unpriced", "negative"] as const) {
    const rows = rejected.filter((r) => r.reason === reason);
    if (rows.length === 0) continue;
    console.warn(
      JSON.stringify({
        evt: "discovery.tvl.rejected",
        t: Date.now(),
        chainId,
        source: "subgraph",
        reason,
        dropped: rows.length,
        kept,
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
