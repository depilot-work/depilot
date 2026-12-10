"use client";

import { useQuery } from "@tanstack/react-query";
import type { Address } from "viem";
import { fetchManagerLedger, type ManagerLedger } from "@/lib/data/ledgerApi";

/** The manager ledger (task_289): one request per manager, shared by the page and every card on it. */
export function useManagerLedger(chainId: number | undefined, manager: Address | undefined) {
  return useQuery<ManagerLedger>({
    queryKey: ["managerLedger", chainId, manager?.toLowerCase()],
    enabled: chainId !== undefined && !!manager,
    staleTime: 60_000,
    queryFn: () => fetchManagerLedger(chainId!, manager!),
  });
}
