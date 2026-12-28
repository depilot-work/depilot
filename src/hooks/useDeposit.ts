"use client";

import { useSendTransaction, useWriteContract } from "wagmi";
import { erc20Abi, type Address } from "viem";
import type { SupportedChainId } from "@config/chains";
import { isNative } from "@/lib/types";
import { useReceipt } from "@/hooks/useTxStatus";

// Deposit = fund the manager directly. ERC-20 has no pull here, so a plain transfer suffices
// (NO approval). Native is a value send to the manager's receive().
//
// Two write hooks (a native send is not a contract write) over the one shared receipt observer. Each
// deposit resets the OTHER hook first: `hash` and `error` prefer the ERC-20 side, so without that a
// native deposit made after an ERC-20 one watched the old transfer's receipt, and an old ERC-20
// rejection kept covering a native deposit that went through.
export function useDeposit(manager: Address | undefined, chainId?: number) {
  const cid = chainId as SupportedChainId | undefined;
  const erc20 = useWriteContract();
  const send = useSendTransaction();

  const hash = erc20.data ?? send.data;
  const { receipt, isConfirming, isConfirmed, reverted, receiptError } = useReceipt(hash, chainId);

  function deposit(currency: Address, amount: bigint) {
    if (!manager || amount <= 0n) return;
    if (isNative(currency)) {
      erc20.reset();
      send.sendTransaction({ to: manager, value: amount, chainId: cid });
    } else {
      send.reset();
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
    isConfirming,
    isConfirmed,
    reverted,
    receiptError,
    /** The block the deposit was mined in (task_326). */
    blockNumber: receipt?.data?.blockNumber,
    error: erc20.error ?? send.error,
    reset: () => {
      erc20.reset();
      send.reset();
    },
  };
}
