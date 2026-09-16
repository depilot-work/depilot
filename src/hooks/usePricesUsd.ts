"use client";

import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import type { Address } from "viem";
import { isNative } from "@/lib/types";
import { stablecoinsFor } from "@config/stablecoins";
import { WETH_BY_CHAIN } from "@config/tokens";

// USD price lookup for the UI (Uniswap API primary). Fetches the hourly-cached token→USD map from
// /api/prices/<chainId> (explore gateway), and returns `get(token) => usd | undefined`:
//   1. Uniswap API price for the token (native ETH aliases to the chain's WETH).
//   2. else $1 floor for a known stablecoin (so a stable the gateway missed still values at par).
//   3. else undefined — callers must NOT fake a volatile token at $1, and since task_078 valuation
//      does not fake it at $0 either: the value is unknown and is shown as such.
// The pool-spot fallback slots in ahead of step 3 where a manager's pools are at hand:
// `withPoolSpotPrices` (src/lib/valuation.ts) wraps this `get` in useManagerView and the volatile
// Allocate screen. The Chainlink-oracle source (src/lib/pricing/usd.ts:chainlinkPriceUsd) is still
// unwired — it needs feed addresses per token, which only the manager's oracle knows.
export function usePricesUsd(chainId?: number) {
  const q = useQuery<Record<string, number>>({
    queryKey: ["token-prices", chainId],
    enabled: !!chainId,
    queryFn: async () => {
      const res = await fetch(`/api/prices/${chainId}`);
      if (!res.ok) return {};
      const j = (await res.json()) as { prices?: Record<string, number> };
      return j.prices ?? {};
    },
    staleTime: 5 * 60_000,
  });

  const prices = q.data;
  const weth = chainId ? WETH_BY_CHAIN[chainId]?.toLowerCase() : undefined;
  const stables = useMemo(
    () => new Set((chainId ? stablecoinsFor(chainId) : null)?.map((a) => a.toLowerCase()) ?? []),
    [chainId],
  );

  // Stable identity while the price map is unchanged. Callers pass `get` into useMemo dependency
  // arrays (useAvgApr weights a whole portfolio behind one), and a fresh closure per render silently
  // turns those into no-ops.
  const get = useCallback(
    (a: Address): number | undefined => {
      const key = isNative(a) ? weth : a.toLowerCase();
      const v = key ? prices?.[key] : undefined;
      if (typeof v === "number" && v > 0) return v;
      if (!isNative(a) && stables.has(a.toLowerCase())) return 1; // known stable the gateway missed
      return undefined;
    },
    [prices, weth, stables],
  );

  return { get, isLoading: q.isLoading };
}
