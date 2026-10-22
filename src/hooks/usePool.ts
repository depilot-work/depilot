"use client";

import { useQuery } from "@tanstack/react-query";
import type { PoolStats, PoolStatsRejectReason } from "@/lib/data/pools";
import type { PoolApr } from "@/lib/data/poolApr";
import { V4_SUBGRAPH_IDS } from "@config/subgraphs";
import { hasPoolDiscovery } from "@config/discovery";

// Single-pool stats via the server route /api/pool/<chainId>/<poolId> (V4 subgraph, key server-side).
// `liquidity` arrives as a string (bigint isn't JSON-serializable) and is revived here.
//
// TWO capability flags, and they are not interchangeable:
//
//   hasFeeHistory — a V4 analytics subgraph is configured for this chain. Only the subgraph carries
//                   `days`, so this is what the 14-day fee-bar panel must gate on (feesPanelState in
//                   src/lib/charts/poolFees.ts distinguishes "no source on this chain" from "loading"
//                   and from "pool not indexed", and collapsing the two flags into one would silently
//                   downgrade Arbitrum's honest explanation to a bare empty chart).
//   hasApr        — some source can produce a fee APR: the subgraph, or the explore gateway. Strictly
//                   wider than hasFeeHistory, which is the entire point of task_056.
// `reason` is set beside `poolError` when the index answered and its record was refused (task_125) —
// the route has sent it since then; the pool-status dot (task_187) is the first client to keep it.
export type PoolQuery = { pool: PoolStats | null; apr?: PoolApr; poolError?: string; reason?: PoolStatsRejectReason };
type RawPoolStats = Omit<PoolStats, "liquidity"> & { liquidity: string };
type RawResponse = {
  pool: RawPoolStats | null;
  apr?: PoolApr;
  poolError?: string;
  reason?: PoolStatsRejectReason;
  error?: string;
};

// Shared by usePool and useAvgApr so the two cannot drift into different shapes on the same cache key.
export const poolQueryKey = (chainId: number, poolId: string) => ["pool", chainId, poolId] as const;

export async function fetchPoolQuery(chainId: number, poolId: string): Promise<PoolQuery> {
  const res = await fetch(`/api/pool/${chainId}/${poolId}`);
  if (!res.ok) throw new Error(`pool ${res.status}`);
  const { pool, apr, poolError, reason, error } = (await res.json()) as RawResponse;
  // `error` means nothing came back at all; `poolError` means the subgraph failed but the APR did
  // not — a partial answer, so it must not throw and discard the part that worked.
  if (error) throw new Error(error);
  return { pool: pool ? { ...pool, liquidity: BigInt(pool.liquidity) } : null, apr, poolError, ...(reason ? { reason } : {}) };
}

export function usePool(chainId: number, poolId: string | undefined) {
  const hasFeeHistory = !!V4_SUBGRAPH_IDS[chainId];
  const hasApr = hasPoolDiscovery(chainId);
  const q = useQuery<PoolQuery>({
    queryKey: poolQueryKey(chainId, poolId ?? ""),
    enabled: hasApr && !!poolId,
    staleTime: 60_000,
    queryFn: () => fetchPoolQuery(chainId, poolId!),
  });
  return {
    ...q,
    pool: q.data?.pool ?? undefined,
    apr: q.data?.apr,
    // A subgraph that answered with an error is a fee-history failure even though the request
    // succeeded — the fees panel must say "source error", not "this pool isn't indexed".
    isError: q.isError || q.data?.poolError !== undefined,
    hasFeeHistory,
    hasApr,
  };
}
