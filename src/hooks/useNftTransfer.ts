"use client";

import { useWriteContract, useWaitForTransactionReceipt } from "wagmi";
import type { Address } from "viem";
import { StableLPManagerAbi } from "@abi/index";
import type { SupportedChainId } from "@config/chains";

// Standard "burn" sink for the non-burnable singleton NFT: the manager forbids transfer to
// address(0) (SingletonBurnForbidden in SingletonNFTOwned._update), so retiring means transferring
// token 1 to a dead address no one controls.
export const DEAD_ADDRESS = "0x000000000000000000000000000000000000dEaD" as Address;
const TOKEN_ID = 1n; // singleton ownership NFT

// Move the manager's ownership NFT (token 1) to a new holder — the primitive behind both "transfer
// ownership" (to a real address) and "burn/retire" (transfer to DEAD_ADDRESS). Uses transferFrom (the
// target is an EOA/dead address, so no ERC721 receiver hook is needed) and clears operators per the
// contract. Owner-only on-chain; render-only here (no signing). Instantiate once per independent
// action so their pending/error states don't collide.
export function useNftTransfer(manager?: Address, chainId?: number) {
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
