"use client";

import { useWriteContract, useWaitForTransactionReceipt } from "wagmi";
import type { Address } from "viem";
import { StableLPManagerAbi } from "@abi/index";
import type { SupportedChainId } from "@config/chains";

const TOKEN_ID = 1n; // singleton ownership NFT

// Transfer a manager to a new owner by moving its ownership NFT (token 1) to that address. This hands
// over control and all funds/positions atomically, and the contract clears operators on transfer.
// Uses transferFrom (not safeTransferFrom) — the target is an EOA, so no receiver hook is needed, and
// this avoids a revert if the address happens to be a non-ERC721Receiver contract. Owner-only on-chain.
export function useTransferManager(manager?: Address, chainId?: number) {
  const cid = chainId as SupportedChainId | undefined;
  const { writeContract, data: hash, isPending, error, reset } = useWriteContract();
  const receipt = useWaitForTransactionReceipt({ hash, chainId: cid });

  function transfer(from: Address, to: Address) {
    if (!manager) return;
    writeContract({
      abi: StableLPManagerAbi,
      address: manager,
      functionName: "transferFrom",
      args: [from, to, TOKEN_ID],
      chainId: cid,
    });
  }

  return {
    transfer,
    hash,
    isPending,
    isConfirming: receipt.isLoading,
    isConfirmed: receipt.isSuccess,
    error,
    reset,
  };
}
