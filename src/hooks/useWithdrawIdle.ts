"use client";

import { encodeFunctionData, type Address } from "viem";
import { useTxStatus } from "@/hooks/useTxStatus";
import { StableLPManagerAbi } from "@abi/index";
import { encodeIdleWithdrawBatch, type IdleWithdrawal } from "@/lib/withdrawIdle";

// Move idle stablecoin OUT of the manager to any recipient via the owner escape hatch
// (executeEncodedTxBatch → an ERC20 transfer, or a native value send). withdrawTo cannot source idle
// (its delta check counts only freed liquidity + swaps), so idle always goes through this path.
// Owner-only on-chain. The two calldata shapes live in lib/withdrawIdle so they can be unit-tested.
//
// Simulated before the wallet signs (`guard`, audit 2026-09 R7): a transfer of more than the manager
// now holds, or from an account that is not the owner, reverts — and in a withdraw sequence that
// failure has to stop the machine BEFORE anything is signed.
export function useWithdrawIdle(manager?: Address, chainId?: number) {
  const { writeContract, guard, cid, status } = useTxStatus(chainId);

  // One idle transfer out of the manager.
  async function withdrawIdle(stable: Address, recipient: Address, amount: bigint) {
    if (amount > 0n) await withdrawIdleBatch([{ stable, amount }], recipient);
  }

  // Several idle transfers in a single tx (e.g. sweep every managed stable to one recipient).
  async function withdrawIdleBatch(items: IdleWithdrawal[], recipient: Address) {
    if (!manager) return;
    const { targets, values, datas } = encodeIdleWithdrawBatch(items, recipient);
    if (targets.length === 0) return;
    const args = [targets, values, datas] as const;
    const data = encodeFunctionData({ abi: StableLPManagerAbi, functionName: "executeEncodedTxBatch", args });
    if (!(await guard(manager, data))) return;
    writeContract({
      abi: StableLPManagerAbi,
      address: manager,
      functionName: "executeEncodedTxBatch",
      args,
      chainId: cid,
    });
  }

  return {
    withdrawIdle,
    withdrawIdleBatch,
    ...status,
  };
}
