"use client";

import type { Address } from "viem";
import { useTxStatus } from "@/hooks/useTxStatus";
import { VolatileLPManagerAbi } from "@abi/index";
import type { RecenterParams } from "@/lib/planner/recenter";

// VolatileLPManager.recenter(params) — move an open position to a new range in one call
// (remove → optional rebalancing swap → re-add under the same salt). onlyAuthorized (owner|operator).
export function useRecenter(manager: Address | undefined, chainId?: number) {
  const { writeContract, cid, status } = useTxStatus(chainId);

  function recenter(params: RecenterParams) {
    if (!manager) return;
    writeContract({ abi: VolatileLPManagerAbi, address: manager, functionName: "recenter", args: [params], chainId: cid });
  }

  return {
    recenter,
    ...status,
  };
}
