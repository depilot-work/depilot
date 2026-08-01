"use client";

import type { Address } from "viem";
import { useTxStatus } from "@/hooks/useTxStatus";
import { StableLPManagerAbi } from "@abi/index";

// Owner-only: wire a WalletPositionDescriptor into the manager so tokenURI() renders NFT artwork.
export function useSetDescriptor(manager: Address | undefined, chainId?: number) {
  const { writeContract, cid, status } = useTxStatus(chainId);

  function setDescriptor(descriptor: Address) {
    if (!manager) return;
    writeContract({
      abi: StableLPManagerAbi,
      address: manager,
      functionName: "setPositionDescriptor",
      args: [descriptor],
      chainId: cid,
    });
  }

  return {
    setDescriptor,
    ...status,
  };
}
