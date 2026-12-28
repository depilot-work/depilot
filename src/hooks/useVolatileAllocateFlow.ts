"use client";

import { useRef } from "react";
import type { Address } from "viem";
import { useVolatileAllocate } from "@/hooks/useVolatileAllocate";
import { useOnConfirmed } from "@/hooks/useOnConfirmed";
import { track } from "@/lib/analytics";
import type { VolatileAllocLeg } from "@/lib/planner/volatileAllocate";

// Volatile allocate plus the `allocate` analytics event the Stable path sends from useAllocateFlow.
// The allocate page returns early into VolatileAllocate before useAllocateFlow, so from Phase 7b
// (2026-07-21) to task_162 no Volatile allocate from the UI ever reached GA4.
//
// The figures are taken when the batch is sent, not when it confirms: by then the rows have been
// re-derived from fresh prices and may describe a different plan.
/** `onConfirmed` gets the block the batch was mined in (task_326). */
export function useVolatileAllocateFlow(manager: Address | undefined, chainId: number, onConfirmed: (blockNumber?: bigint) => void) {
  const tx = useVolatileAllocate(manager, chainId);
  const sent = useRef<{ positions: number; usdTotal: number } | null>(null);

  function allocate(legs: VolatileAllocLeg[], usdTotal: number) {
    sent.current = { positions: legs.length, usdTotal };
    return tx.allocate(legs);
  }

  useOnConfirmed(tx.isConfirmed && !!tx.hash, () => {
    const s = sent.current;
    sent.current = null;
    if (s) track("allocate", { chain_id: chainId, positions: s.positions, usd_total: s.usdTotal, mode: "volatile" });
    onConfirmed(tx.blockNumber);
  });

  return { ...tx, allocate };
}
