"use client";

import { useQuery } from "@tanstack/react-query";
import { usePublicClient } from "wagmi";
import type { Address, Hex } from "viem";
import { fetchPositionHistory, type HistoryClient, type PositionHistory } from "@/lib/data/positionHistory";
import { factoryFromBlock } from "@/lib/contracts";
import type { SupportedChainId } from "@config/chains";

// On-demand position history: disabled by default (no RPC until the user clicks). `load()` triggers the
// scan; it stays cached afterwards. Bounded to the position's lifetime (see fetchPositionHistory).
export function usePositionHistory(manager: Address | undefined, chainId: number | undefined, salt: Hex | undefined, openedAt: bigint) {
  const cid = chainId as SupportedChainId | undefined;
  const client = usePublicClient({ chainId: cid });

  const q = useQuery<PositionHistory>({
    queryKey: ["positionHistory", chainId, manager, salt],
    enabled: false, // manual — only runs on load()
    staleTime: 5 * 60_000,
    queryFn: () =>
      fetchPositionHistory(
        client as unknown as HistoryClient,
        manager!,
        salt!,
        openedAt,
        chainId !== undefined ? (factoryFromBlock(chainId) ?? 0n) : 0n,
      ),
  });

  return {
    data: q.data,
    loading: q.isFetching,
    error: q.error as Error | undefined,
    loaded: q.isSuccess,
    load: () => {
      if (client && manager && salt) q.refetch();
    },
  };
}
