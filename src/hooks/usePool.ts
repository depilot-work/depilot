"use client";

import { useQuery } from "@tanstack/react-query";
import type { PoolStats } from "@/lib/data/pools";
import { V4_SUBGRAPH_IDS } from "@config/subgraphs";

// Single-pool stats via the server route /api/pool/<chainId>/<poolId> (V4 subgraph, key server-side).
// `hasSource` is the client-safe check (subgraph id configured); the server returns null if the key
// is missing. `liquidity` arrives as a string (bigint isn't JSON-serializable) and is revived here.
type RawPoolStats = Omit<PoolStats, "liquidity"> & { liquidity: string };

export function usePool(chainId: number, poolId: string | undefined) {
  const hasSource = !!V4_SUBGRAPH_IDS[chainId];
  const q = useQuery<PoolStats | null>({
    queryKey: ["pool", chainId, poolId],
    enabled: hasSource && !!poolId,
    staleTime: 60_000,
    queryFn: async () => {
      const res = await fetch(`/api/pool/${chainId}/${poolId}`);
      if (!res.ok) throw new Error(`pool ${res.status}`);
      const { pool, error } = (await res.json()) as { pool: RawPoolStats | null; error?: string };
      if (error) throw new Error(error);
      return pool ? { ...pool, liquidity: BigInt(pool.liquidity) } : null;
    },
  });
  return { ...q, hasSource };
}
