"use client";

import { useQueries } from "@tanstack/react-query";
import { useMemo } from "react";
import { fetchPoolQuery, poolQueryKey, type PoolQuery } from "@/hooks/usePool";
import type { PoolApr } from "@/lib/data/poolApr";
import { hasPoolDiscovery } from "@config/discovery";

// Fee APR for a set of pools at once, keyed by poolId.
//
// Extracted from useAvgApr so that every surface which lists pools — the manager's configured-pool
// chips, the allocate rows, the volatile tiles — reads the SAME number for a pool as the position
// card does, through the same route, the same query key and the same 60s staleTime. Four surfaces
// each growing their own fetch is how "one pool, one number" (task_031, task_075) gets broken
// structurally rather than by regression.
//
// Sharing poolQueryKey with usePool also means these lists are usually free: a manager page has
// already warmed the cache for every pool it holds a position in.
export type PoolAprs = {
  /** APR for one poolId (case-insensitive), or undefined while loading / with no source. */
  get: (poolId: string) => PoolApr | undefined;
  /** False on chains with no discovery at all — the caller should render nothing, not a dash. */
  hasSource: boolean;
};

export function usePoolAprs(chainId: number, poolIds: readonly string[]): PoolAprs {
  const hasSource = hasPoolDiscovery(chainId);

  // De-duped by lowercase, original case kept for the fetch. Callers build `poolIds` with map(), so
  // it is a fresh array identity on most renders — the memo keys off its CONTENT instead.
  const idsKey = poolIds.join("|").toLowerCase();
  const ids = useMemo(() => {
    const byLower = new Map<string, string>();
    for (const id of poolIds) byLower.set(id.toLowerCase(), id);
    return [...byLower.values()];
  }, [idsKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const results = useQueries({
    queries: ids.map((poolId) => ({
      queryKey: poolQueryKey(chainId, poolId),
      enabled: hasSource,
      staleTime: 60_000,
      queryFn: (): Promise<PoolQuery> => fetchPoolQuery(chainId, poolId),
    })),
  });

  // useQueries hands back a new array identity every render, so the memo below depends on a
  // primitive signature of the only part that matters instead of on `results` itself. Same trick,
  // and same reason, as the one task_045 put into useAvgApr.
  const signature = ids
    .map((poolId, i) => {
      const apr = results[i]?.data?.apr;
      return `${poolId.toLowerCase()}=${apr?.pct ?? ""}:${apr?.windowDays ?? ""}:${apr?.source ?? ""}`;
    })
    .join("|");

  const byPool = useMemo(() => {
    const m = new Map<string, PoolApr>();
    for (const entry of signature ? signature.split("|") : []) {
      const [id, rest] = entry.split("=");
      const [pct, windowDays, source] = (rest ?? "").split(":");
      if (pct && source) m.set(id, { pct: Number(pct), windowDays: Number(windowDays) || 0, source: source as PoolApr["source"] });
    }
    return m;
  }, [signature]);

  return useMemo(
    () => ({ get: (poolId: string) => byPool.get(poolId.toLowerCase()), hasSource }),
    [byPool, hasSource],
  );
}
