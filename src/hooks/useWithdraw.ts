"use client";

import { encodeFunctionData, type Address } from "viem";
import { useTxStatus } from "@/hooks/useTxStatus";
import { StableLPManagerAbi } from "@abi/index";
import type { WithdrawToParams } from "@/lib/planner/withdraw";

// withdrawTo(params) — owner-only drain: deliver `amount` of requestedStable straight to recipient.
//
// Simulated before the wallet signs (`guard`, audit 2026-09 R7): `withdrawTo` takes an EXACT amount
// and refuses to deliver less (`AmountNotDelivered`, task_050), so a plan a block old can revert — and
// a failed simulation lands in `error`, which aborts the withdraw sequence like a rejected signature.
export function useWithdraw(manager: Address | undefined, chainId?: number) {
  const { writeContract, guard, cid, status } = useTxStatus(chainId);

  async function withdraw(params: WithdrawToParams) {
    if (!manager) return;
    const args = [params] as const;
    const data = encodeFunctionData({ abi: StableLPManagerAbi, functionName: "withdrawTo", args });
    if (!(await guard(manager, data))) return;
    writeContract({
      abi: StableLPManagerAbi,
      address: manager,
      functionName: "withdrawTo",
      args,
      chainId: cid,
    });
  }

  return { withdraw, ...status };
}
