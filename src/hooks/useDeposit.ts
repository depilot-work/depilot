"use client";

import { useSendTransaction, useWriteContract, useWaitForTransactionReceipt } from "wagmi";
import { erc20Abi, type Address } from "viem";
import type { SupportedChainId } from "@config/chains";
import { isNative } from "@/lib/types";

// Deposit = fund the manager directly. ERC-20 has no pull here, so a plain transfer suffices
// (NO approval). Native is a value send to the manager's receive().
export function useDeposit(manager: Address | undefined, chainId?: number) {
  const cid = chainId as SupportedChainId | undefined;
  const erc20 = useWriteContract();
  const send = useSendTransaction();

  const hash = erc20.data ?? send.data;
  const receipt = useWaitForTransactionReceipt({ hash, chainId: cid });

  function deposit(currency: Address, amount: bigint) {
    if (!manager || amount <= 0n) return;
    if (isNative(currency)) {
      send.sendTransaction({ to: manager, value: amount, chainId: cid });
    } else {
      erc20.writeContract({
        abi: erc20Abi,
        address: currency,
        functionName: "transfer",
        args: [manager, amount],
        chainId: cid,
      });
    }
  }

  return {
    deposit,
    hash,
    isPending: erc20.isPending || send.isPending,
    isConfirming: receipt.isLoading,
    // Mined AND succeeded — `receipt.isSuccess` is true for a revert as well (task_050).
    isConfirmed: receipt.data?.status === "success",
    reverted: receipt.data?.status === "reverted",
    error: erc20.error ?? send.error,
    reset: () => {
      erc20.reset();
      send.reset();
    },
  };
}
