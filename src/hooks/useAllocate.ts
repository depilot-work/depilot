"use client";

import { useWriteContract, useWaitForTransactionReceipt } from "wagmi";
import type { Address } from "viem";
import { StableLPManagerAbi } from "@abi/index";
import type { SupportedChainId } from "@config/chains";
import type { AllocLeg } from "@/lib/planner/allocate";

// allocate(legs) deploys idle balance; allocateFrom(stable, amount, legs) draws down a named
// just-deposited stable (snapshot-guarded on-chain). Both are onlyAuthorized (owner|operator).
export function useAllocate(manager: Address | undefined, chainId?: number) {
  const cid = chainId as SupportedChainId | undefined;
  const { writeContract, data: hash, isPending, error, reset } = useWriteContract();
  const receipt = useWaitForTransactionReceipt({ hash, chainId: cid });

  function allocate(legs: AllocLeg[]) {
    if (!manager || legs.length === 0) return;
    writeContract({ abi: StableLPManagerAbi, address: manager, functionName: "allocate", args: [legs], chainId: cid });
  }

  function allocateFrom(stable: Address, amount: bigint, legs: AllocLeg[]) {
    if (!manager || legs.length === 0) return;
    writeContract({
      abi: StableLPManagerAbi,
      address: manager,
      functionName: "allocateFrom",
      args: [stable, amount, legs],
      chainId: cid,
    });
  }

  return {
    allocate,
    allocateFrom,
    hash,
    isPending,
    isConfirming: receipt.isLoading,
    isConfirmed: receipt.isSuccess,
    error,
    reset,
  };
}
