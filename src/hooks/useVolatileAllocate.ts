"use client";

import type { Address } from "viem";
import { useTxStatus } from "@/hooks/useTxStatus";
import { VolatileLPManagerAbi } from "@abi/index";
import type { VolatileAllocLeg } from "@/lib/planner/volatileAllocate";

// VolatileLPManager.allocate(legs) — deploys idle balance into per-call ranges (salt-keyed, N per pool).
// onlyAuthorized (owner|operator). Volatile has NO allocateFrom (draw is from idle balances).
export function useVolatileAllocate(manager: Address | undefined, chainId?: number) {
  const { writeContract, cid, status } = useTxStatus(chainId);

  function allocate(legs: VolatileAllocLeg[]) {
    if (!manager || legs.length === 0) return;
    writeContract({ abi: VolatileLPManagerAbi, address: manager, functionName: "allocate", args: [legs], chainId: cid });
  }

  return {
    allocate,
    ...status,
  };
}
