"use client";

import { useQuery } from "@tanstack/react-query";
import { usePublicClient } from "wagmi";
import type { SupportedChainId } from "@config/chains";

// Resolve a block's unix timestamp (seconds). Block timestamps are immutable, so cache forever.
// Dedupes automatically via the query key (same block → one fetch).
export function useCreatedAt(blockNumber: bigint | undefined, chainId?: number) {
  const client = usePublicClient({ chainId: chainId as SupportedChainId | undefined });
  return useQuery({
    queryKey: ["block-ts", chainId, blockNumber?.toString()],
    enabled: !!client && blockNumber !== undefined,
    staleTime: Infinity,
    gcTime: Infinity,
    queryFn: async () => Number((await client!.getBlock({ blockNumber })).timestamp),
  });
}
