"use client";

import { useQuery } from "@tanstack/react-query";
import type { Address } from "viem";
import { fetchManagerHistoryFromApi, type ManagerHistory } from "@/lib/data/positionHistoryApi";

/**
 * Which source answered for this manager, for display only.
 *
 * Deliberately `enabled: false`: this hook never fetches. It subscribes to the SAME cache entry
 * `useRealisedYield` already fills on the manager page — the badge is a second reader of one request,
 * not a second request. On a page that does not ask for history, it renders nothing rather than
 * spending a round trip to say where data would have come from.
 */
export function useHistorySource(
  chainId: number | undefined,
  manager: Address | undefined,
): { source: ManagerHistory["source"] | undefined; indexedToBlock?: number } {
  const q = useQuery<ManagerHistory>({
    queryKey: ["managerHistory", chainId, manager],
    enabled: false,
    queryFn: () => fetchManagerHistoryFromApi(chainId!, manager!),
  });
  return { source: q.data?.source, indexedToBlock: q.data?.indexedToBlock };
}
