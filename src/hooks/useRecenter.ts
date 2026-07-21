"use client";

import { useWriteContract, useWaitForTransactionReceipt } from "wagmi";
import type { Address } from "viem";
import { VolatileLPManagerAbi } from "@abi/index";
import type { SupportedChainId } from "@config/chains";
import type { RecenterParams } from "@/lib/planner/recenter";

// VolatileLPManager.recenter(params) — move an open position to a new range in one call
// (remove → optional rebalancing swap → re-add under the same salt). onlyAuthorized (owner|operator).
export function useRecenter(manager: Address | undefined, chainId?: number) {
  const cid = chainId as SupportedChainId | undefined;
  const { writeContract, data: hash, isPending, error, reset } = useWriteContract();
  const receipt = useWaitForTransactionReceipt({ hash, chainId: cid });

  function recenter(params: RecenterParams) {
    if (!manager) return;
    writeContract({ abi: VolatileLPManagerAbi, address: manager, functionName: "recenter", args: [params], chainId: cid });
  }

  return {
    recenter,
    hash,
    isPending,
    isConfirming: receipt.isLoading,
    isConfirmed: receipt.isSuccess,
    error,
    reset,
  };
}
