"use client";

import { useQueryClient } from "@tanstack/react-query";
import type { Address } from "viem";

// wagmi's query-key heads for on-chain reads. Subgraph history and log scans stay out: they are heavy,
// loaded on demand, and carry their own freshness rules.
const CHAIN_READS = new Set<unknown>(["readContract", "readContracts", "balance"]);

/**
 * Call once a transaction that moved this manager's funds confirms (task_297). Every cached on-chain
 * read that names the manager — config with idle balances, positions, the NFT artwork — becomes stale:
 * the ones on screen refetch now, the rest when their screen opens.
 *
 * Without it they live out the global 30s `staleTime` (providers.tsx), and the next screen shows the
 * state from before the transaction: Allocate with $0 idle right after a deposit, the portfolio with
 * no position right after an allocate. This does not loosen that default — nothing refetches on focus,
 * on a timer, or while someone is typing.
 */
export function useRefreshManager(manager: Address | undefined) {
  const qc = useQueryClient();
  return () => {
    if (!manager) return;
    const needle = manager.toLowerCase();
    void qc.invalidateQueries({
      // The hash, not the key: it is already a string, with bigint args serialised by wagmi.
      predicate: (q) => CHAIN_READS.has(q.queryKey[0]) && q.queryHash.toLowerCase().includes(needle),
    });
  };
}
