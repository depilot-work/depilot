"use client";

import { useWriteContract, useWaitForTransactionReceipt } from "wagmi";
import type { Address, Hex } from "viem";
import { StableLPManagerAbi } from "@abi/index";
import type { SupportedChainId } from "@config/chains";
import type { AllocLeg } from "@/lib/planner/allocate";

// claimFees(salt) harvests a position's fees to idle; reinvest(leg) compounds them back in.
// Both onlyAuthorized (owner|operator).
export function useFeeActions(manager: Address | undefined, chainId?: number) {
  const cid = chainId as SupportedChainId | undefined;
  const { writeContract, data: hash, isPending, error, reset, variables } = useWriteContract();
  const receipt = useWaitForTransactionReceipt({ hash, chainId: cid });

  function claimFees(salt: Hex) {
    if (!manager) return;
    writeContract({ abi: StableLPManagerAbi, address: manager, functionName: "claimFees", args: [salt], chainId: cid });
  }

  function reinvest(leg: AllocLeg) {
    if (!manager) return;
    writeContract({ abi: StableLPManagerAbi, address: manager, functionName: "reinvest", args: [leg], chainId: cid });
  }

  return {
    claimFees,
    reinvest,
    hash,
    pendingFn: variables?.functionName as string | undefined,
    isPending,
    isConfirming: receipt.isLoading,
    isConfirmed: receipt.isSuccess,
    error,
    reset,
  };
}
