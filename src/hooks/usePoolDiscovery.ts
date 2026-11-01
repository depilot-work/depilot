"use client";

import { useQuery } from "@tanstack/react-query";
import type { PoolCandidate } from "@/lib/data/pools";
import type { DiscoveryProbe } from "@/lib/data/discover";
import { hasPoolDiscovery } from "@config/discovery";

// Hookless stable/stable pool discovery for the current chain. Reads the hourly-cached server route
// (/api/pools/<chainId>), which asks the Uniswap explore gateway first and the V4 subgraph only in
// reserve (task_189), server-side — so the Graph key never reaches the client. `hasSource` is decided client-side (static) so the UI can choose discovery vs the
// manual pool form before the request resolves.

type PoolsResponse = {
  chainId: number;
  source: "subgraph" | "gateway" | "none" | "empty" | "error";
  updatedAt?: number;
  pools: PoolCandidate[];
  // The upstream had nothing (or failed) and the route served its last good snapshot instead.
  stale?: boolean;
  // The gateway snapshot's own clock (epoch ms) and whether its APRs were withheld as too old (task_218).
  dataAt?: number;
  aprStale?: boolean;
  // Which upstreams were queried — so an empty result can say where we looked.
  tried?: DiscoveryProbe[];
  error?: string;
};

export function usePoolDiscovery(chainId: number, stableOnly = true) {
  const hasSource = hasPoolDiscovery(chainId);
  const q = useQuery<PoolsResponse>({
    queryKey: ["pools", chainId, stableOnly],
    enabled: hasSource,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      // Volatile discovery (stableOnly=false) requests any hookless pair; Stable keeps stable/stable.
      const res = await fetch(`/api/pools/${chainId}?stableOnly=${stableOnly}`);
      if (!res.ok) throw new Error(`pools ${res.status}`);
      const json = (await res.json()) as PoolsResponse;
      if (json.error) throw new Error(json.error);
      return { ...json, pools: json.pools ?? [] };
    },
  });
  // `data` stays the candidate list (what every caller renders); freshness travels alongside it.
  return {
    ...q,
    data: q.data?.pools,
    stale: q.data?.stale ?? false,
    aprStale: q.data?.aprStale ?? false,
    dataAt: q.data?.dataAt,
    tried: q.data?.tried ?? [],
    hasSource,
  };
}
