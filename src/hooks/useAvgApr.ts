"use client";

import { useMemo } from "react";
import type { Address } from "viem";
import { poolIdOf } from "@/lib/planner/allocate";
import { stableToUsd } from "@/lib/format";
import { valueUsd } from "@/lib/pricing/usd";
import { usePoolAprs } from "@/hooks/usePoolAprs";
import type { MetaGet, PriceGet } from "@/lib/valuation";
import type { PositionView } from "@/lib/types";

// Position-value-weighted mean fee APR across a manager's open positions, plus the averaging window
// those figures came from. The per-pool fetching lives in usePoolAprs, which shares its query key,
// route and staleTime with usePool — so this tile and the position cards under it cannot disagree
// about a pool they both read.
//
// Gated on hasPoolDiscovery (inside usePoolAprs), not on a configured subgraph: /api/pool answers
// with a gateway fee APR on the chains that have no healthy V4 analytics indexer, which is why this
// tile read "—" on Ethereum and Arbitrum for as long as it existed.
//
// The window is returned rather than swallowed. Within one chain every position shares a source, so
// it is a single honest number; the caller prints it next to the average the way the position cards
// print theirs.
export function useAvgApr(
  positions: readonly PositionView[] | undefined,
  chainId: number,
  get: MetaGet,
  price?: PriceGet,
): { pct: number; windowDays: number; avgPct?: number; avgWindowDays?: number } | undefined {
  // Unique poolIds (original case for the fetch), de-duped by lowercase inside the hook.
  const poolIds = useMemo(() => (positions ?? []).map((p) => poolIdOf(p.key)), [positions]);
  const aprs = usePoolAprs(chainId, poolIds);

  return useMemo(() => {
    if (!positions?.length || !aprs.hasSource) return undefined;

    const usd = (raw: bigint, token: Address): number => {
      const px = price?.(token);
      return px !== undefined ? valueUsd(raw, get(token).decimals, px) : stableToUsd(raw, get(token).decimals);
    };

    let weighted = 0;
    let totalWeight = 0;
    // The 14-day mean, weighted the same way. Weighted separately from the headline because a pool
    // served by the gateway has no smoothed figure at all, and folding a missing one in as zero
    // would drag the average down with a number nobody measured.
    let weightedAvg = 0;
    let avgWeight = 0;
    let avgWindowDays = 0;
    // The narrowest window in the mix, so the label can never claim more days than the shakiest
    // input actually had. In practice one chain means one source and they are all equal.
    let windowDays = 0;
    for (const p of positions) {
      const apr = aprs.get(poolIdOf(p.key));
      if (apr === undefined) continue;
      const w = usd(p.amount0, p.key.currency0) + usd(p.amount1, p.key.currency1);
      if (w <= 0) continue;
      weighted += apr.pct * w;
      totalWeight += w;
      if (apr.avgPct !== undefined) {
        weightedAvg += apr.avgPct * w;
        avgWeight += w;
        avgWindowDays = avgWindowDays === 0 ? (apr.avgWindowDays ?? 0) : Math.min(avgWindowDays, apr.avgWindowDays ?? 0);
      }
      windowDays = windowDays === 0 ? apr.windowDays : Math.min(windowDays, apr.windowDays);
    }
    if (totalWeight <= 0) return undefined;
    return {
      pct: weighted / totalWeight,
      windowDays,
      // Only when EVERY weighted position had one: a mean over some of the money is not the mean.
      avgPct: avgWeight > 0 && avgWeight === totalWeight ? weightedAvg / avgWeight : undefined,
      avgWindowDays: avgWeight > 0 && avgWeight === totalWeight ? avgWindowDays : undefined,
    };
  }, [positions, aprs, get, price]);
}
