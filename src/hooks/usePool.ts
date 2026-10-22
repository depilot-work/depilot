"use client";

import { useQuery } from "@tanstack/react-query";
import type { PoolDay, PoolStats, PoolStatsRejectReason } from "@/lib/data/pools";
import type { PoolApr } from "@/lib/data/poolApr";
import type { ReserveState } from "@/lib/data/poolView";
import { hasPoolDiscovery } from "@config/discovery";

// Single-pool stats via the server route /api/pool/<chainId>/<poolId>: the Uniswap gateway first, the
// V4 subgraph (The Graph) in reserve since task_189. `liquidity` (reserve record only) arrives as a
// string (bigint isn't JSON-serializable) and is revived here.
//
// One capability flag since task_189: `hasSource` — the gateway serves the chain, or a subgraph is
// configured. Before, the fee bars gated on the subgraph alone (`hasFeeHistory`), because only the
// subgraph carried daily history; the gateway's per-pool record carries daily volume too, so the APR
// and the bars now share a source.
//
// `reason` is set beside `poolError` when the reserve answered and its record was refused (task_125);
// the pool-status dot (task_187) keeps it.
export type PoolQuery = {
  pool: PoolStats | null;
  apr?: PoolApr;
  days?: PoolDay[];
  daysSource?: "gateway" | "subgraph";
  gatewayError?: string;
  poolError?: string;
  reserve?: ReserveState;
  reason?: PoolStatsRejectReason;
};
type RawPoolStats = Omit<PoolStats, "liquidity"> & { liquidity: string };
type RawResponse = Omit<PoolQuery, "pool"> & { pool: RawPoolStats | null; error?: string };

// Shared by usePool and usePoolAprs so the two cannot drift into different shapes on the same cache key.
export const poolQueryKey = (chainId: number, poolId: string) => ["pool", chainId, poolId] as const;

export async function fetchPoolQuery(chainId: number, poolId: string): Promise<PoolQuery> {
  const res = await fetch(`/api/pool/${chainId}/${poolId}`);
  if (!res.ok) throw new Error(`pool ${res.status}`);
  const { pool, apr, days, daysSource, gatewayError, poolError, reserve, reason, error } = (await res.json()) as RawResponse;
  // `error` means nothing came back at all; `gatewayError` / `poolError` mean a source failed while
  // the route answered — a partial answer, so it must not throw and discard the part that worked.
  if (error) throw new Error(error);
  return {
    pool: pool ? { ...pool, liquidity: BigInt(pool.liquidity) } : null,
    apr,
    // An older route (mid-deploy) sends the reserve record's days only.
    days: days ?? pool?.days,
    ...(daysSource ? { daysSource } : {}),
    ...(gatewayError !== undefined ? { gatewayError } : {}),
    ...(poolError !== undefined ? { poolError } : {}),
    ...(reserve ? { reserve } : {}),
    ...(reason ? { reason } : {}),
  };
}

export function usePool(chainId: number, poolId: string | undefined) {
  const hasSource = hasPoolDiscovery(chainId);
  const q = useQuery<PoolQuery>({
    queryKey: poolQueryKey(chainId, poolId ?? ""),
    enabled: hasSource && !!poolId,
    staleTime: 60_000,
    queryFn: () => fetchPoolQuery(chainId, poolId!),
  });
  return {
    ...q,
    pool: q.data?.pool ?? undefined,
    apr: q.data?.apr,
    days: q.data?.days,
    gatewayFailed: q.data?.gatewayError !== undefined,
    reserve: q.data?.reserve,
    hasSource,
  };
}
