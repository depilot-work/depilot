"use client";

import { useQuery } from "@tanstack/react-query";
import type { Address } from "viem";
import { fetchWatchTerms, fetchWatches } from "@/lib/watchApi";

/** The Watcher's terms (price, period, bot) — rarely change; a failed read hides the offer, nothing else. */
export function useWatchTerms(enabled = true) {
  return useQuery({ queryKey: ["watch-terms"], queryFn: fetchWatchTerms, enabled, staleTime: 10 * 60_000, retry: 1 });
}

/** The manager's watches and their current advice (task_232). Polled: advice changes with the price. */
export function useWatches(chainId: number, manager: Address | undefined) {
  return useQuery({
    queryKey: ["watches", chainId, manager?.toLowerCase()],
    queryFn: () => fetchWatches(chainId, manager!),
    enabled: !!manager,
    refetchInterval: 60_000,
    retry: 1,
  });
}
