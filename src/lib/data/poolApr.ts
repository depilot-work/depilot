import { feeAprLast24h, feeAprWindowAvg } from "@/lib/valuation";
import { GATEWAY_CHAINS } from "@config/discovery";

// Which source answered, over how long, and — where the source has daily history — the smoothed
// figure beside it.
//
// `pct` is the headline and is always a 24-hour number (task_083): the last complete day where a V4
// analytics subgraph serves the chain, and the gateway's own rolling 24h volume where it does not.
// Before that the same "% APR" label meant a 14-day average on Unichain and Base and a single day on
// Ethereum and Arbitrum, and nothing but a small suffix distinguished them.
//
// `avgPct` keeps the 14-day mean rather than discarding it. One day of one pool's fees, annualised,
// moves several-fold on a single large swap — the responsive number and the stable one answer
// different questions, and the product shows both instead of picking a side for the reader.
export type PoolApr = {
  pct: number;
  windowDays: number;
  source: "subgraph" | "gateway";
  /**
   * Mean over the 14 calendar days to the index's clock (task_156). Absent on the gateway, which has
   * no per-day history at all.
   */
  avgPct?: number;
  /** How many calendar days `avgPct` covers — fewer than 14 only for a pool younger than that. */
  avgWindowDays?: number;
};

/// Fee APR for one pool, subgraph first and the explore gateway second.
///
/// Kept out of the route handler so it is testable without Next's cache: the route supplies
/// `loadGatewayAprs` already wrapped in `unstable_cache`, a test supplies a plain function.
///
/// The fallback is the whole point of task_056. Ethereum and Arbitrum have no healthy V4 analytics
/// indexer (config/subgraphs.ts), the app gated APR on having one, and so every position card on
/// those chains read "APR —" — while the gateway had been serving a fee APR for them all along, which
/// the create wizard has displayed since task_031.
export async function resolvePoolApr(
  chainId: number,
  poolId: string,
  // `tvlUsd` absent: a token without a price (task_155) — no base for a subgraph APR, so the gateway's.
  pool: { tvlUsd?: number; days: readonly { feesUsd: number; date?: number }[]; indexedAt?: number } | null | undefined,
  loadGatewayAprs: (chainId: number) => Promise<Record<string, { aprPct?: number }>>,
): Promise<PoolApr | undefined> {
  // Subgraph first where it answered. The headline is one day so that every chain states the same
  // window; the fortnight travels alongside it as `avgPct` for the surfaces that have room for it.
  if (pool?.days.length) {
    const pct = feeAprLast24h(pool.days, pool.tvlUsd, pool.indexedAt);
    if (pct !== undefined) {
      const avg = feeAprWindowAvg(pool.days, pool.tvlUsd, pool.indexedAt);
      return {
        pct,
        windowDays: 1,
        source: "subgraph",
        avgPct: avg?.pct,
        avgWindowDays: avg?.windowDays,
      };
    }
  }

  if (!GATEWAY_CHAINS.has(chainId)) return undefined;
  try {
    const pct = (await loadGatewayAprs(chainId))[poolId.toLowerCase()]?.aprPct;
    return pct === undefined ? undefined : { pct, windowDays: 1, source: "gateway" };
  } catch {
    // A gateway hiccup means no APR for this render, not a failed pool request: the caller still
    // wants `pool`, and the card already knows how to say "—".
    return undefined;
  }
}
