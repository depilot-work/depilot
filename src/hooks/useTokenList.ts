"use client";

import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import type { ListedToken } from "@/lib/data/tokenList";

// Per-chain token universe for the Manual pool picker (symbol search). Reads the daily-cached
// /api/tokens/<chainId> list; returns the tokens + an address→token map.
export function useTokenList(chainId?: number) {
  const q = useQuery<ListedToken[]>({
    queryKey: ["token-list", chainId],
    enabled: !!chainId,
    staleTime: 60 * 60 * 1000,
    queryFn: async () => {
      const res = await fetch(`/api/tokens/${chainId}`);
      if (!res.ok) return [];
      const j = (await res.json()) as { tokens?: ListedToken[] };
      return j.tokens ?? [];
    },
  });

  const tokens = useMemo(() => q.data ?? [], [q.data]);
  const byAddress = useMemo(() => {
    const m = new Map<string, ListedToken>();
    for (const t of tokens) m.set(t.address.toLowerCase(), t);
    return m;
  }, [tokens]);

  return { tokens, byAddress, isLoading: q.isLoading };
}
