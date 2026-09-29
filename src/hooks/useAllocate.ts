"use client";

import { encodeFunctionData, type Address } from "viem";
import { useTxStatus } from "@/hooks/useTxStatus";
import { StableLPManagerAbi } from "@abi/index";
import type { AllocLeg } from "@/lib/planner/allocate";

// allocate(legs) deploys idle balance; allocateFrom(stable, amount, legs) draws down a named
// just-deposited stable (snapshot-guarded on-chain). Both are onlyAuthorized (owner|operator).
//
// Both are simulated before the wallet signs (`guard`, audit 2026-09 R7): a leg's `minLiquidity` is
// priced off a read that can be seconds old, and an operator's pre-swap is checked inside the oracle —
// reverts a wallet shows as "likely to fail" with no reason.
export function useAllocate(manager: Address | undefined, chainId?: number) {
  const { writeContract, guard, cid, status } = useTxStatus(chainId);

  async function allocate(legs: AllocLeg[]) {
    if (!manager || legs.length === 0) return;
    const args = [legs] as const;
    const data = encodeFunctionData({ abi: StableLPManagerAbi, functionName: "allocate", args });
    if (!(await guard(manager, data))) return;
    writeContract({ abi: StableLPManagerAbi, address: manager, functionName: "allocate", args, chainId: cid });
  }

  async function allocateFrom(stable: Address, amount: bigint, legs: AllocLeg[]) {
    if (!manager || legs.length === 0) return;
    const args = [stable, amount, legs] as const;
    const data = encodeFunctionData({ abi: StableLPManagerAbi, functionName: "allocateFrom", args });
    if (!(await guard(manager, data))) return;
    writeContract({
      abi: StableLPManagerAbi,
      address: manager,
      functionName: "allocateFrom",
      args,
      chainId: cid,
    });
  }

  return {
    allocate,
    allocateFrom,
    ...status,
  };
}
