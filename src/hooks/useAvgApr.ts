"use client";

import { useQueries } from "@tanstack/react-query";
import { useMemo } from "react";
import type { Address } from "viem";
import { poolIdOf } from "@/lib/planner/allocate";
import { stableToUsd } from "@/lib/format";
import { valueUsd } from "@/lib/pricing/usd";
import { fetchPoolQuery, poolQueryKey, type PoolQuery } from "@/hooks/usePool";
import type { MetaGet, PriceGet } from "@/lib/valuation";
import type { PositionView } from "@/lib/types";
import { hasPoolDiscovery } from "@config/discovery";

// Position-value-weighted mean fee APR across a manager's open positions, plus the averaging window
// those figures came from. Fetches each unique pool once through the same route, query key and
// revival as usePool — literally the same functions, so the two hooks cannot disagree about the shape
// of a cache entry they share.
//
// Gated on hasPoolDiscovery, not on a configured subgraph: /api/pool answers with a gateway fee APR
// on the chains that have no healthy V4 analytics indexer, which is why this tile read "—" on
// Ethereum and Arbitrum for as long as it existed.
//
// The window is returned rather than swallowed. Within one chain every position shares a source, so
// it is a single honest number; the caller prints it next to the average the way the position cards
// print theirs.
export function useAvgApr(
  positions: readonly PositionView[] | undefined,
  chainId: number,
  get: MetaGet,
  price?: PriceGet,
): { pct: number; windowDays: number } | undefined {
  const hasSource = hasPoolDiscovery(chainId);

  // Unique poolIds (original case for the fetch), de-duped by lowercase.
  const poolIds = useMemo(() => {
    const byLower = new Map<string, string>();
    for (const p of positions ?? []) {
      const id = poolIdOf(p.key);
      byLower.set(id.toLowerCase(), id);
    }
    return [...byLower.values()];
  }, [positions]);

  const results = useQueries({
    queries: poolIds.map((poolId) => ({
      queryKey: poolQueryKey(chainId, poolId),
      enabled: hasSource,
      staleTime: 60_000,
      queryFn: (): Promise<PoolQuery> => fetchPoolQuery(chainId, poolId),
    })),
  });

  // useQueries returns a NEW array identity on every render, so listing `results` in a dependency
  // array makes the memo below fire every time — which is what it used to do. Collapse the only part
  // of it that matters (poolId → APR + window) into a primitive signature, and depend on that instead.
  const aprSignature = poolIds
    .map((poolId, i) => {
      const apr = results[i]?.data?.apr;
      return `${poolId.toLowerCase()}=${apr?.pct ?? ""}:${apr?.windowDays ?? ""}`;
    })
    .join("|");

  const aprByPool = useMemo(() => {
    const m = new Map<string, { pct: number; windowDays: number }>();
    for (const entry of aprSignature ? aprSignature.split("|") : []) {
      const [id, rest] = entry.split("=");
      const [pct, windowDays] = (rest ?? "").split(":");
      if (pct) m.set(id, { pct: Number(pct), windowDays: Number(windowDays) || 0 });
    }
    return m;
  }, [aprSignature]);

  return useMemo(() => {
    if (!positions?.length || !hasSource) return undefined;
    if (aprByPool.size === 0) return undefined;

    const usd = (raw: bigint, token: Address): number => {
      const px = price?.(token);
      return px !== undefined ? valueUsd(raw, get(token).decimals, px) : stableToUsd(raw, get(token).decimals);
    };

    let weighted = 0;
    let totalWeight = 0;
    // The narrowest window in the mix, so the label can never claim more days than the shakiest
    // input actually had. In practice one chain means one source and they are all equal.
    let windowDays = 0;
    for (const p of positions) {
      const apr = aprByPool.get(poolIdOf(p.key).toLowerCase());
      if (apr === undefined) continue;
      const w = usd(p.amount0, p.key.currency0) + usd(p.amount1, p.key.currency1);
      if (w <= 0) continue;
      weighted += apr.pct * w;
      totalWeight += w;
      windowDays = windowDays === 0 ? apr.windowDays : Math.min(windowDays, apr.windowDays);
    }
    return totalWeight > 0 ? { pct: weighted / totalWeight, windowDays } : undefined;
  }, [positions, aprByPool, hasSource, get, price]);
}
