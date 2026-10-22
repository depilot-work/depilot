import { feeAprLast24h } from "@/lib/valuation";
import { GATEWAY_CHAINS } from "@config/discovery";

// Which source answered, over how long.
//
// `pct` is always a 24-hour number (task_083). Since task_189 it is the gateway's rolling 24h first —
// the figure the create wizard's shelf prints for the same pool — and the subgraph's last complete
// day only when the gateway has nothing for the pool. The subgraph is a reserve: The Graph key stopped
// being paid for on 2026-10-22, and the app must not depend on it for anything the gateway can say.
//
// There is no smoothed 14-day figure any more (`avgPct`, task_156 — removed by task_189). It existed
// only where the subgraph answered, so it was the one APR figure the gateway could not back, and the
// owner's decision was one number everywhere: the 24h one.
export type PoolApr = {
  pct: number;
  windowDays: number;
  source: "subgraph" | "gateway";
};

/// Fee APR for one pool: the explore gateway first, the subgraph only when the gateway has nothing.
///
/// Kept out of the route handler so it is testable without Next's cache: the route supplies
/// `loadGatewayAprs` already wrapped in `unstable_cache`, a test supplies a plain function.
///
/// Three sources, in order:
///   1. the ExploreStats map (`loadGatewayAprs`) — the same per-chain answer the wizard's shelf is
///      built from, so a pool reads one number on both screens (task_031);
///   2. `gatewayPct` — the per-pool gateway record's own 24h figure, for a pool below ExploreStats'
///      top-hundred cutoff, which the map does not list;
///   3. `pool` — the subgraph record, in reserve.
///
/// The fifth parameter is optional so callers written before task_189 keep compiling unchanged.
export async function resolvePoolApr(
  chainId: number,
  poolId: string,
  // `tvlUsd` absent: a token without a price (task_155) — no base for a subgraph APR.
  pool: { tvlUsd?: number; days: readonly { feesUsd: number; date?: number }[]; indexedAt?: number } | null | undefined,
  loadGatewayAprs: (chainId: number) => Promise<Record<string, { aprPct?: number }>>,
  extra: { gatewayPct?: number } = {},
): Promise<PoolApr | undefined> {
  if (GATEWAY_CHAINS.has(chainId)) {
    try {
      const pct = (await loadGatewayAprs(chainId))[poolId.toLowerCase()]?.aprPct;
      if (pct !== undefined) return { pct, windowDays: 1, source: "gateway" };
    } catch {
      // A gateway hiccup means this source has no APR for this render, not a failed pool request: the
      // next source may still have one, and the card already knows how to say "—".
    }
  }
  if (extra.gatewayPct !== undefined && Number.isFinite(extra.gatewayPct)) {
    return { pct: extra.gatewayPct, windowDays: 1, source: "gateway" };
  }
  if (pool?.days.length) {
    const pct = feeAprLast24h(pool.days, pool.tvlUsd, pool.indexedAt);
    if (pct !== undefined) return { pct, windowDays: 1, source: "subgraph" };
  }
  return undefined;
}
