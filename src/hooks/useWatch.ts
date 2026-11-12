"use client";

import { useQuery } from "@tanstack/react-query";
import type { Address } from "viem";
import type { ManagerWatchView } from "@/lib/watch";
import { fetchManagerWatch, fetchWatchStrategy, fetchWatchTerms } from "@/lib/watchApi";

/** The Watcher's terms (price, period, bot) — rarely change; a failed read hides the offer, nothing else. */
export function useWatchTerms(enabled = true) {
  return useQuery({ queryKey: ["watch-terms"], queryFn: fetchWatchTerms, enabled, staleTime: 10 * 60_000, retry: 1 });
}

/** The manager's watches and their current advice (task_232). Polled: advice changes with the price. */
const managerWatch = (chainId: number, manager: Address | undefined) => ({
  queryKey: ["watches", chainId, manager?.toLowerCase()],
  queryFn: () => fetchManagerWatch(chainId, manager!),
  enabled: !!manager,
  refetchInterval: 60_000,
  retry: 1,
});

export function useWatches(chainId: number, manager: Address | undefined) {
  return useQuery({ ...managerWatch(chainId, manager), select: (d: ManagerWatchView) => d.watches });
}

/** The manager's bindings every browser sees (task_234) — the same request as useWatches. Empty when the service does not answer. */
export function useSharedBindings(chainId: number, manager: Address | undefined) {
  return useQuery({ ...managerWatch(chainId, manager), select: (d: ManagerWatchView) => d.bindings });
}

/** Can the Watcher follow this strategy (task_233)? Asked before the panel offers it, not after a signature. */
export function useWatchStrategy(id: string, enabled = true) {
  return useQuery({ queryKey: ["watch-strategy", id], queryFn: () => fetchWatchStrategy(id), enabled, staleTime: 10 * 60_000, retry: 1 });
}
