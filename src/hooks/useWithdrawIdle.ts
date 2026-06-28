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

  function withdrawIdle(stable: Address, recipient: Address, amount: bigint) {
    if (!manager || amount <= 0n) return;
    const data = encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [recipient, amount] });
    writeContract({
      abi: StableLPManagerAbi,
      address: manager,
      functionName: "executeEncodedTxBatch",
      args: [[stable], [0n], [data]],
      chainId: cid,
    });
  }

  return {
    withdrawIdle,
    hash,
    isPending,
    isConfirming: receipt.isLoading,
    isConfirmed: receipt.isSuccess,
    error,
    reset,
  };
}
