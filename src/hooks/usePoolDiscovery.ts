"use client";

import { useQuery } from "@tanstack/react-query";
import { fetchHooklessPools, type PoolCandidate } from "@/lib/data/pools";
import { v4SubgraphUrl } from "@config/subgraphs";

// Hookless stable-pool discovery for the current chain (V4 subgraph; mainnets only).
// Returns hasSource=false where no subgraph/key is configured (e.g. Unichain Sepolia) so the
// UI can fall back to manual pool entry.
export function usePoolDiscovery(chainId: number, stableOnly = true) {
  const hasSource = !!v4SubgraphUrl(chainId);
  const minTvlUsd = 1_000;
  const q = useQuery<PoolCandidate[]>({
    queryKey: ["pools", chainId, stableOnly, minTvlUsd],
    enabled: hasSource,
    queryFn: () => fetchHooklessPools(chainId, { stableOnly, first: 50, minTvlUsd }),
    staleTime: 60_000,
  });
  return { ...q, hasSource };
}
