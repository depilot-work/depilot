"use client";

import { encodeFunctionData, type Address } from "viem";
import { useTxStatus } from "@/hooks/useTxStatus";
import { VolatileLPManagerAbi } from "@abi/index";
import type { RecenterParams } from "@/lib/planner/recenter";

// VolatileLPManager.recenter(params) — move an open position to a new range in one call
// (remove → optional rebalancing swap → re-add under the same salt). onlyAuthorized (owner|operator).
//
// Simulated before the wallet signs (`guard`, audit 2026-09 R7). A recenter carries a `minLiquidity`
// and a pre-swap limit priced off a read that can be seconds old, and an operator's is checked against
// the oracle besides — `MinLiquidityNotMet`, `SwapSlippage`, `SpotPriceOutOfBounds` all reach a wallet
// as "likely to fail" with no name, and as "User rejected" once the user backs out.
export function useRecenter(manager: Address | undefined, chainId?: number) {
  const { writeContract, guard, cid, status } = useTxStatus(chainId);

  async function recenter(params: RecenterParams) {
    if (!manager) return;
    const args = [params] as const;
    const data = encodeFunctionData({ abi: VolatileLPManagerAbi, functionName: "recenter", args });
    if (!(await guard(manager, data))) return;
    writeContract({ abi: VolatileLPManagerAbi, address: manager, functionName: "recenter", args, chainId: cid });
  }

  return {
    recenter,
    ...status,
  };
}
