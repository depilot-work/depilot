"use client";

import type { Address, Hex } from "viem";
import { useTxStatus } from "@/hooks/useTxStatus";
import { VolatileLPManagerAbi } from "@abi/index";

// VolatileLPManager.claimFees(salt) harvests a position's fees to idle. onlyAuthorized (owner|operator).
// Volatile has NO reinvest (unlike Stable) — compounding is done via allocate.
export function useVolatileFeeActions(manager: Address | undefined, chainId?: number) {
  const { writeContract, cid, status } = useTxStatus(chainId);

  function claimFees(salt: Hex) {
    if (!manager) return;
    writeContract({ abi: VolatileLPManagerAbi, address: manager, functionName: "claimFees", args: [salt], chainId: cid });
  }

  return {
    claimFees,
    ...status,
  };
}
