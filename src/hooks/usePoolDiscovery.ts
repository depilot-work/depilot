"use client";

import { useQuery } from "@tanstack/react-query";
import type { PoolCandidate } from "@/lib/data/pools";
import { hasPoolDiscovery } from "@config/discovery";

// Hookless stable/stable pool discovery for the current chain. Reads the hourly-cached server route
// (/api/pools/<chainId>) which picks the V4 subgraph or the Uniswap explore gateway server-side —
// so the Graph key never reaches the client and mainnet/Arbitrum/Base are covered even without a
// served subgraph. `hasSource` is decided client-side (static) so the UI can choose discovery vs the
// manual pool form before the request resolves.

type PoolsResponse = {
  chainId: number;
  source: "subgraph" | "gateway" | "none" | "error";
  updatedAt?: number;
  pools: PoolCandidate[];
  error?: string;
};

export function usePoolDiscovery(chainId: number, stableOnly = true) {
  const hasSource = hasPoolDiscovery(chainId);
  const q = useQuery<PoolCandidate[]>({
    queryKey: ["pools", chainId, stableOnly],
    enabled: hasSource,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const res = await fetch(`/api/pools/${chainId}`);
      if (!res.ok) throw new Error(`pools ${res.status}`);
      const json = (await res.json()) as PoolsResponse;
      if (json.error) throw new Error(json.error);
      // The server already returns stable/stable hookless pools (the supported product surface),
      // so `stableOnly` no longer changes the request; kept for call-site compatibility.
      return json.pools ?? [];
    },
  });
  return { ...q, hasSource };
}
