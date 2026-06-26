"use client";

import { useQuery } from "@tanstack/react-query";
import { fetchPool, type PoolStats } from "@/lib/data/pools";
import { v4SubgraphUrl } from "@config/subgraphs";

// Single-pool stats from the V4 subgraph (mainnets only). hasSource=false where no subgraph exists.
export function usePool(chainId: number, poolId: string | undefined) {
  const hasSource = !!v4SubgraphUrl(chainId);
  const q = useQuery<PoolStats | null>({
    queryKey: ["pool", chainId, poolId],
    enabled: hasSource && !!poolId,
    queryFn: () => fetchPool(chainId, poolId!),
    staleTime: 60_000,
  });
  return { ...q, hasSource };
}
