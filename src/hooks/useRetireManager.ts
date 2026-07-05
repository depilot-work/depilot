"use client";

import { useWriteContract, useWaitForTransactionReceipt } from "wagmi";
import type { Address } from "viem";
import { StableLPManagerAbi } from "@abi/index";
import type { SupportedChainId } from "@config/chains";

// The manager is a singleton ERC-721 (TOKEN_ID = 1) and forbids transfer to address(0)
// (SingletonBurnForbidden in SingletonNFTOwned._update), so it can't be truly burned. Retiring it
// means transferring token 1 to a dead address no one controls — control is renounced forever and
// the manager drops out of the owner's list. A regular transfer (to != 0) is allowed and, per the
// contract, also clears all operators.
export const DEAD_ADDRESS = "0x000000000000000000000000000000000000dEaD" as Address;
const TOKEN_ID = 1n; // singleton ownership NFT

// Retire a manager by sending its ownership NFT to the dead address. Owner-only on-chain; the UI
// additionally gates this on empty idle + no open positions so no funds are stranded.
export function useRetireManager(manager: Address | undefined, chainId?: number) {
  const cid = chainId as SupportedChainId | undefined;
  const { writeContract, data: hash, isPending, error, reset } = useWriteContract();
  const receipt = useWaitForTransactionReceipt({ hash, chainId: cid });

  function retire(owner: Address) {
    if (!manager) return;
    writeContract({
      abi: StableLPManagerAbi,
      address: manager,
      functionName: "transferFrom",
      args: [owner, DEAD_ADDRESS, TOKEN_ID],
      chainId: cid,
    });
  }

  return {
    retire,
    hash,
    isPending,
    isConfirming: receipt.isLoading,
    isConfirmed: receipt.isSuccess,
    error,
    reset,
  };
}
