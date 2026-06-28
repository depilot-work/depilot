"use client";

import { useWriteContract, useWaitForTransactionReceipt } from "wagmi";
import { encodeFunctionData, erc20Abi, type Address } from "viem";
import { StableLPManagerAbi } from "@abi/index";
import type { SupportedChainId } from "@config/chains";

// Move idle stablecoin OUT of the manager to any recipient via the owner escape hatch
// (executeEncodedTxBatch → a plain ERC20 transfer). withdrawTo cannot source idle (its delta check
// counts only freed liquidity + swaps), so idle always goes through this path. Owner-only on-chain.
export function useWithdrawIdle(manager?: Address, chainId?: number) {
  const cid = chainId as SupportedChainId | undefined;
  const { writeContract, data: hash, isPending, error, reset } = useWriteContract();
  const receipt = useWaitForTransactionReceipt({ hash, chainId: cid });

  // One ERC20 transfer of idle out of the manager.
  function withdrawIdle(stable: Address, recipient: Address, amount: bigint) {
    if (amount > 0n) withdrawIdleBatch([{ stable, amount }], recipient);
  }

  // Several idle transfers in a single tx (e.g. sweep every managed stable to one recipient).
  function withdrawIdleBatch(items: { stable: Address; amount: bigint }[], recipient: Address) {
    if (!manager) return;
    const live = items.filter((i) => i.amount > 0n);
    if (live.length === 0) return;
    const targets = live.map((i) => i.stable);
    const values = live.map(() => 0n);
    const datas = live.map((i) => encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [recipient, i.amount] }));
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
