"use client";

import { useWriteContract, useWaitForTransactionReceipt } from "wagmi";
import { type Address } from "viem";
import { StableLPManagerAbi } from "@abi/index";
import type { SupportedChainId } from "@config/chains";
import { encodeIdleWithdrawBatch, type IdleWithdrawal } from "@/lib/withdrawIdle";

// Move idle stablecoin OUT of the manager to any recipient via the owner escape hatch
// (executeEncodedTxBatch → an ERC20 transfer, or a native value send). withdrawTo cannot source idle
// (its delta check counts only freed liquidity + swaps), so idle always goes through this path.
// Owner-only on-chain. The two calldata shapes live in lib/withdrawIdle so they can be unit-tested.
export function useWithdrawIdle(manager?: Address, chainId?: number) {
  const cid = chainId as SupportedChainId | undefined;
  const { writeContract, data: hash, isPending, error, reset } = useWriteContract();
  const receipt = useWaitForTransactionReceipt({ hash, chainId: cid });

  // One idle transfer out of the manager.
  function withdrawIdle(stable: Address, recipient: Address, amount: bigint) {
    if (amount > 0n) withdrawIdleBatch([{ stable, amount }], recipient);
  }

  // Several idle transfers in a single tx (e.g. sweep every managed stable to one recipient).
  function withdrawIdleBatch(items: IdleWithdrawal[], recipient: Address) {
    if (!manager) return;
    const { targets, values, datas } = encodeIdleWithdrawBatch(items, recipient);
    if (targets.length === 0) return;
    writeContract({
      abi: StableLPManagerAbi,
      address: manager,
      functionName: "executeEncodedTxBatch",
      args: [targets, values, datas],
      chainId: cid,
    });
  }

  return {
    withdrawIdle,
    withdrawIdleBatch,
    hash,
    isPending,
    isConfirming: receipt.isLoading,
    isConfirmed: receipt.isSuccess,
    error,
    reset,
  };
}
