"use client";

import { useQueries } from "@tanstack/react-query";
import { useMemo } from "react";
import type { Address } from "viem";
import type { PoolStats } from "@/lib/data/pools";
import { poolIdOf } from "@/lib/planner/allocate";
import { stableToUsd } from "@/lib/format";
import { valueUsd } from "@/lib/pricing/usd";
import { feeAprPct } from "@/lib/valuation";
import type { MetaGet, PriceGet } from "@/lib/valuation";
import type { PositionView } from "@/lib/types";
import { V4_SUBGRAPH_IDS } from "@config/subgraphs";

type RawPoolStats = Omit<PoolStats, "liquidity"> & { liquidity: string };

// Position-value-weighted mean fee APR across a manager's open positions. Fetches each unique pool's
// stats once (same /api/pool route + revival as usePool) and TVL-weights `feeAprPct` by position value.
// Returns undefined when no position has pool analytics — the V4 subgraph is Unichain-only, so this
// stays undefined on chains without a configured subgraph (ETH/Arbitrum/Base). No extra RPC: subgraph.
export function useAvgApr(
  positions: readonly PositionView[] | undefined,
  chainId: number,
  get: MetaGet,
  price?: PriceGet,
): number | undefined {
  const hasSource = !!V4_SUBGRAPH_IDS[chainId];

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
      queryKey: ["pool", chainId, poolId],
      enabled: hasSource,
      staleTime: 60_000,
      queryFn: async (): Promise<PoolStats | null> => {
        const res = await fetch(`/api/pool/${chainId}/${poolId}`);
        if (!res.ok) throw new Error(`pool ${res.status}`);
        const { pool, error } = (await res.json()) as { pool: RawPoolStats | null; error?: string };
        if (error) throw new Error(error);
        return pool ? { ...pool, liquidity: BigInt(pool.liquidity) } : null;
      },
    })),
  });

  // useQueries returns a NEW array identity on every render, so listing `results` in a dependency
  // array makes the memo below fire every time — which is what it used to do. Collapse the only part
  // of it that matters (poolId → APR) into a primitive signature, and depend on that instead.
  const aprSignature = poolIds
    .map((poolId, i) => {
      const stats = results[i]?.data;
      const apr = stats ? feeAprPct(stats.days, stats.tvlUsd ?? 0) : undefined;
      return `${poolId.toLowerCase()}=${apr ?? ""}`;
    })
    .join("|");

  const aprByPool = useMemo(() => {
    const m = new Map<string, number>();
    for (const entry of aprSignature ? aprSignature.split("|") : []) {
      const [id, apr] = entry.split("=");
      if (apr) m.set(id, Number(apr));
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
    for (const p of positions) {
      const apr = aprByPool.get(poolIdOf(p.key).toLowerCase());
      if (apr === undefined) continue;
      const w = usd(p.amount0, p.key.currency0) + usd(p.amount1, p.key.currency1);
      if (w <= 0) continue;
      weighted += apr * w;
      totalWeight += w;
    }
    return totalWeight > 0 ? weighted / totalWeight : undefined;
  }, [positions, aprByPool, hasSource, get, price]);
}
