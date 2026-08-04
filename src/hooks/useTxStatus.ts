"use client";

import { useWaitForTransactionReceipt, useWriteContract } from "wagmi";
import type { SupportedChainId } from "@config/chains";

/**
 * The write-and-wait plumbing every manager action repeats: cast the chain id, open a
 * `useWriteContract`, wire its hash into `useWaitForTransactionReceipt`, and expose the same
 * seven-key status object the tx UI components consume.
 *
 * Thirteen hooks had their own copy of exactly this. What they do NOT share, deliberately, is the
 * `writeContract` call itself: passing the ABI and function name through a generic helper would erase
 * viem's argument type-checking, and these calls encode transactions that move funds. So callers keep
 * their own fully-typed `writeContract({ abi: StableLPManagerAbi, functionName: "allocate", ... })`
 * and spread `status` into whatever else they return.
 */
export function useTxStatus(chainId?: number) {
  const cid = chainId as SupportedChainId | undefined;
  const { writeContract, data: hash, isPending, error, reset, variables } = useWriteContract();
  const receipt = useWaitForTransactionReceipt({ hash, chainId: cid });

  // `receipt.isSuccess` means a receipt ARRIVED, not that the transaction did anything. viem's
  // `waitForTransactionReceipt` resolves for a reverted transaction exactly as it does for a
  // successful one — it never reads `receipt.status` — so treating isSuccess as confirmation reports
  // a revert as a completed action. Withdraw did precisely that: an `AmountNotDelivered` revert
  // toasted "Withdrawal complete" and replaced the form with an empty result panel, with no error
  // anywhere (`error` here is the WRITE error, and the write succeeded). Every one of the thirteen
  // hooks over this had the same hole.
  const confirmed = receipt.data?.status === "success";
  const reverted = receipt.data?.status === "reverted";

  return {
    /** Pass the ABI/functionName/args at the call site so they stay type-checked against the ABI. */
    writeContract,
    /** The chain id, already narrowed for wagmi. */
    cid,
    /** What the last write was called with — `useFeeActions` uses it to tell claim from reinvest. */
    variables,
    receipt,
    status: {
      hash,
      isPending,
      isConfirming: receipt.isLoading,
      /** Mined AND succeeded. A reverted transaction is never confirmed. */
      isConfirmed: confirmed,
      /** Mined and reverted. Nothing happened on chain, but the write itself did not fail — callers
       *  that gate on `error` alone will hang, so anything with a step machine must watch this. */
      reverted,
      error,
      reset,
    },
  };
}
