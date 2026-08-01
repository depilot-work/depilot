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
      isConfirmed: receipt.isSuccess,
      error,
      reset,
    },
  };
}
