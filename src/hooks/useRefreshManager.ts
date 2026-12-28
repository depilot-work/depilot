"use client";

import { useQueryClient } from "@tanstack/react-query";
import type { Address } from "viem";

// wagmi's query-key heads for on-chain reads. Subgraph history and log scans stay out: they are heavy,
// loaded on demand, and carry their own freshness rules.
const CHAIN_READS = new Set<unknown>(["readContract", "readContracts", "balance"]);

/**
 * Where the block of the last confirmed transaction that moved this manager's funds is kept, for the
 * life of the tab (task_326): the ledger is read against it, and until its cursor reaches that block
 * it describes the manager from before the transaction.
 */
export const ledgerAwaitKey = (chainId: number | undefined, manager: Address | undefined) => ["ledgerAwait", chainId, manager?.toLowerCase()] as const;

/**
 * Call once a transaction that moved this manager's funds confirms (task_297). Every cached on-chain
 * read that names the manager — config with idle balances, positions, the NFT artwork — becomes stale:
 * the ones on screen refetch now, the rest when their screen opens.
 *
 * Without it they live out the global 30s `staleTime` (providers.tsx), and the next screen shows the
 * state from before the transaction: Allocate with $0 idle right after a deposit, the portfolio with
 * no position right after an allocate. This does not loosen that default — nothing refetches on focus,
 * on a timer, or while someone is typing.
 *
 * The manager's ledger goes stale with them (task_326), and refetching it is not enough: lp-insight
 * scans behind the head, so a fresh answer may still predate the transaction. Pass the receipt's
 * block and `useManagerLedger` waits for a cursor at or past it — fresh balances against old
 * deposits read as a profit the size of the deposit.
 */
export function useRefreshManager(manager: Address | undefined, chainId?: number) {
  const qc = useQueryClient();
  return (blockNumber?: bigint) => {
    if (!manager) return;
    const needle = manager.toLowerCase();
    if (blockNumber !== undefined && chainId !== undefined) {
      const key = ledgerAwaitKey(chainId, manager);
      // Kept for the tab: nothing observes this entry between screens, and the default gcTime would drop it.
      qc.setQueryDefaults(["ledgerAwait"], { gcTime: Infinity, staleTime: Infinity });
      const prev = qc.getQueryData<bigint>(key);
      if (prev === undefined || blockNumber > prev) qc.setQueryData<bigint>(key, blockNumber);
    }
    void qc.invalidateQueries({
      // The hash, not the key: it is already a string, with bigint args serialised by wagmi.
      predicate: (q) =>
        (CHAIN_READS.has(q.queryKey[0]) && q.queryHash.toLowerCase().includes(needle)) ||
        (q.queryKey[0] === "managerLedger" && (chainId === undefined || q.queryKey[1] === chainId) && q.queryKey[2] === needle),
    });
  };
}
