"use client";

import type { Address } from "viem";
import { useTxStatus } from "@/hooks/useTxStatus";
import { StableLPManagerAbi } from "@abi/index";
import type { WithdrawToParams } from "@/lib/planner/withdraw";

// withdrawTo(params) — owner-only drain: deliver `amount` of requestedStable straight to recipient.
export function useWithdraw(manager: Address | undefined, chainId?: number) {
  const { writeContract, cid, status } = useTxStatus(chainId);

  function withdraw(params: WithdrawToParams) {
    if (!manager) return;
    writeContract({
      abi: StableLPManagerAbi,
      address: manager,
      functionName: "withdrawTo",
      args: [params],
      chainId: cid,
    });
  }

  return { withdraw, ...status };
}
