"use client";

import type { Address, Hex } from "viem";
import { useTxStatus } from "@/hooks/useTxStatus";
import { StableLPManagerAbi } from "@abi/index";
import type { AllocLeg } from "@/lib/planner/allocate";

// claimFees(salt) harvests a position's fees to idle; reinvest(leg) compounds them back in.
// Both onlyAuthorized (owner|operator).
export function useFeeActions(manager: Address | undefined, chainId?: number) {
  const { writeContract, cid, variables, status } = useTxStatus(chainId);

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
    pendingFn: variables?.functionName as string | undefined,
    ...status,
  };
}
