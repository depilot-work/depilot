"use client";

import { useWriteContract, useWaitForTransactionReceipt } from "wagmi";
import type { Address } from "viem";
import { VolatileLPManagerAbi } from "@abi/index";
import type { SupportedChainId } from "@config/chains";
import type { VolatileAllocLeg } from "@/lib/planner/volatileAllocate";

// VolatileLPManager.allocate(legs) — deploys idle balance into per-call ranges (salt-keyed, N per pool).
// onlyAuthorized (owner|operator). Volatile has NO allocateFrom (draw is from idle balances).
export function useVolatileAllocate(manager: Address | undefined, chainId?: number) {
  const cid = chainId as SupportedChainId | undefined;
  const { writeContract, data: hash, isPending, error, reset } = useWriteContract();
  const receipt = useWaitForTransactionReceipt({ hash, chainId: cid });

  function allocate(legs: VolatileAllocLeg[]) {
    if (!manager || legs.length === 0) return;
    writeContract({ abi: VolatileLPManagerAbi, address: manager, functionName: "allocate", args: [legs], chainId: cid });
  }

  return {
    allocate,
    hash,
    isPending,
    isConfirming: receipt.isLoading,
    isConfirmed: receipt.isSuccess,
    error,
    reset,
  };
}
