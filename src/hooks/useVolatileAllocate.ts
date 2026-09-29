"use client";

import { encodeFunctionData, type Address } from "viem";
import { usePreflight } from "@/hooks/usePreflight";
import { useTxStatus } from "@/hooks/useTxStatus";
import { VolatileLPManagerAbi } from "@abi/index";
import type { VolatileAllocLeg } from "@/lib/planner/volatileAllocate";

// VolatileLPManager.allocate(legs) — deploys idle balance into per-call ranges (salt-keyed, N per pool).
// onlyAuthorized (owner|operator). Volatile has NO allocateFrom (draw is from idle balances).
//
// Simulated before the wallet signs (see usePreflight): a leg priced a few seconds ago can revert
// `MinLiquidityNotMet`, and an operator's `SpotPriceOutOfBounds`, and the wallet shows neither (task_133).
export function useVolatileAllocate(manager: Address | undefined, chainId?: number) {
  const { writeContract, cid, status } = useTxStatus(chainId);
  const pre = usePreflight(cid);

  async function allocate(legs: VolatileAllocLeg[]) {
    if (!manager || legs.length === 0) return;
    const data = encodeFunctionData({ abi: VolatileLPManagerAbi, functionName: "allocate", args: [legs] });
    if (!(await pre.preflight(manager, data))) return;
    writeContract({ abi: VolatileLPManagerAbi, address: manager, functionName: "allocate", args: [legs], chainId: cid });
  }

  return {
    allocate,
    ...status,
    isPending: status.isPending || pre.simulating,
    error: pre.error ?? status.error,
    reset: () => {
      pre.clear();
      status.reset();
    },
  };
}
