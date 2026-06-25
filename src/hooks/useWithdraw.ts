"use client";

import { useWriteContract, useWaitForTransactionReceipt } from "wagmi";
import type { Address } from "viem";
import { StableLPManagerAbi } from "@abi/index";
import type { SupportedChainId } from "@config/chains";
import type { WithdrawToParams } from "@/lib/planner/withdraw";

// withdrawTo(params) — owner-only drain: deliver `amount` of requestedStable straight to recipient.
export function useWithdraw(manager: Address | undefined, chainId?: number) {
  const cid = chainId as SupportedChainId | undefined;
  const { writeContract, data: hash, isPending, error, reset } = useWriteContract();
  const receipt = useWaitForTransactionReceipt({ hash, chainId: cid });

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

  return { withdraw, hash, isPending, isConfirming: receipt.isLoading, isConfirmed: receipt.isSuccess, error, reset };
}
