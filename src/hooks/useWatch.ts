"use client";

import { useQuery } from "@tanstack/react-query";
import type { Address } from "viem";
import { useAccount, useReadContract } from "wagmi";
import type { SupportedChainId } from "@config/chains";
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

const OWNER_OF_ABI = [
  { type: "function", name: "ownerOf", stateMutability: "view", inputs: [{ name: "tokenId", type: "uint256" }], outputs: [{ type: "address" }] },
] as const;

/** Is the connected wallet the manager's owner (`ownerOf(1)`)? The one who may sign a Watch or a Bind. */
export function useIsManagerOwner(chainId: number, manager: Address, enabled = true): boolean {
  const { address } = useAccount();
  const owner = useReadContract({
    address: manager,
    abi: OWNER_OF_ABI,
    functionName: "ownerOf",
    args: [1n],
    chainId: chainId as SupportedChainId,
    query: { enabled: enabled && !!address },
  });
  return !!address && typeof owner.data === "string" && owner.data.toLowerCase() === address.toLowerCase();
}

/** Can the Watcher follow this strategy (task_233)? Asked before the panel offers it, not after a signature. */
export function useWatchStrategy(id: string, enabled = true) {
  return useQuery({ queryKey: ["watch-strategy", id], queryFn: () => fetchWatchStrategy(id), enabled, staleTime: 10 * 60_000, retry: 1 });
}
