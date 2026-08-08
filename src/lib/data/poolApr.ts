import { feeAprPct } from "@/lib/valuation";
import { GATEWAY_CHAINS } from "@config/discovery";

// Which source answered, and over how many days. Both travel with the percentage because the same
// "% APR" label means a 14-day average on a chain with a V4 analytics subgraph and a single day's
// volume on one served only by Uniswap's explore gateway — see fmtAprWindow in src/lib/format.ts.
export type PoolApr = { pct: number; windowDays: number; source: "subgraph" | "gateway" };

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
  pool: { tvlUsd: number; days: readonly { feesUsd: number }[] } | null | undefined,
  loadGatewayAprs: (chainId: number) => Promise<Record<string, { aprPct?: number }>>,
): Promise<PoolApr | undefined> {
  // Subgraph first where it answered: up to 14 days averaged, so a less jumpy number than one day of
  // volume. This is the expression the position card used to evaluate inline; it moved here so the
  // day count travels with the percentage instead of being re-derived by every caller.
  if (pool?.days.length) {
    const pct = feeAprPct(pool.days, pool.tvlUsd);
    if (pct !== undefined) return { pct, windowDays: pool.days.length, source: "subgraph" };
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
