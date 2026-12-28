"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Address } from "viem";
import { fetchManagerLedger, ledgerBehind, type ManagerLedger } from "@/lib/data/ledgerApi";
import { ledgerAwaitKey } from "@/hooks/useRefreshManager";

/** How often the ledger is asked again while it has not reached this tab's last transaction (task_326). */
export const LEDGER_CATCHUP_MS = 15_000;

/**
 * The manager ledger (task_289): one request per manager, shared by the page and every card on it.
 *
 * `behind` (task_326): this tab confirmed a transaction of the manager at a block the ledger's cursor
 * has not reached — its deposits are older than the balances on screen. Only then is it polled, and
 * past the browser's HTTP cache; once it catches up the poll stops. No standing poll: providers.tsx
 * turned that off on purpose.
 */
export function useManagerLedger(chainId: number | undefined, manager: Address | undefined) {
  const qc = useQueryClient();
  const awaitKey = ledgerAwaitKey(chainId, manager);
  const ledgerKey = ["managerLedger", chainId, manager?.toLowerCase()] as const;
  // Never fetched: a subscription to what useRefreshManager writes, so the page re-renders on it.
  const awaited = useQuery<bigint>({
    queryKey: awaitKey,
    enabled: false,
    staleTime: Infinity,
    gcTime: Infinity,
    queryFn: () => qc.getQueryData<bigint>(awaitKey) ?? 0n,
  }).data;
  const q = useQuery<ManagerLedger>({
    queryKey: ledgerKey,
    enabled: chainId !== undefined && !!manager,
    staleTime: 60_000,
    // Both read at call time, not from this render: the refetch useRefreshManager starts runs before
    // the render that sees the new block.
    queryFn: () => {
      const block = qc.getQueryData<bigint>(awaitKey);
      const prev = qc.getQueryData<ManagerLedger>(ledgerKey);
      const fresh = block !== undefined && (prev?.cursor === undefined || prev.cursor < block);
      return fetchManagerLedger(chainId!, manager!, { fresh });
    },
    refetchInterval: (query) => (ledgerBehind(query.state.data, qc.getQueryData<bigint>(awaitKey)) ? LEDGER_CATCHUP_MS : false),
  });
  return { ...q, behind: ledgerBehind(q.data, awaited) };
}
