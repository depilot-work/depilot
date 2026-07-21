"use client";

import { useWriteContract, useWaitForTransactionReceipt } from "wagmi";
import type { Address, Hex } from "viem";
import { VolatileLPManagerAbi } from "@abi/index";
import type { SupportedChainId } from "@config/chains";

// VolatileLPManager.claimFees(salt) harvests a position's fees to idle. onlyAuthorized (owner|operator).
// Volatile has NO reinvest (unlike Stable) — compounding is done via allocate.
export function useVolatileFeeActions(manager: Address | undefined, chainId?: number) {
  const cid = chainId as SupportedChainId | undefined;
  const { writeContract, data: hash, isPending, error, reset } = useWriteContract();
  const receipt = useWaitForTransactionReceipt({ hash, chainId: cid });

  function claimFees(salt: Hex) {
    if (!manager) return;
    writeContract({ abi: VolatileLPManagerAbi, address: manager, functionName: "claimFees", args: [salt], chainId: cid });
  }

  return {
    claimFees,
    hash,
    isPending,
    isConfirming: receipt.isLoading,
    isConfirmed: receipt.isSuccess,
    error,
    reset,
  };
}
