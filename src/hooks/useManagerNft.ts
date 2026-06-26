"use client";

import { useMemo } from "react";
import type { Address } from "viem";
import { useReadContract } from "wagmi";
import { StableLPManagerAbi } from "@abi/index";
import { isChainDeployed } from "@/lib/contracts";
import { decodeTokenUri } from "@/lib/nft";
import type { SupportedChainId } from "@config/chains";

const ZERO = "0x0000000000000000000000000000000000000000";
const TOKEN_ID = 1n; // singleton

// The manager's on-chain NFT artwork. `tokenURI(1)` reverts when no descriptor is wired, so the read
// is non-retrying and a revert is treated as "no artwork" (not an error surfaced to the user).
export function useManagerNft(manager?: Address, chainId?: number) {
  const enabled = !!manager && chainId !== undefined && isChainDeployed(chainId);
  const cid = chainId as SupportedChainId | undefined;

  const desc = useReadContract({
    abi: StableLPManagerAbi,
    address: manager,
    functionName: "positionDescriptor",
    chainId: cid,
    query: { enabled, retry: false },
  });

  const uri = useReadContract({
    abi: StableLPManagerAbi,
    address: manager,
    functionName: "tokenURI",
    args: [TOKEN_ID],
    chainId: cid,
    query: { enabled, retry: false },
  });

  const meta = useMemo(() => decodeTokenUri(uri.data as string | undefined), [uri.data]);
  const descriptor = desc.data as Address | undefined;

  return {
    image: meta?.image,
    name: meta?.name,
    descriptor,
    hasDescriptor: !!descriptor && descriptor.toLowerCase() !== ZERO,
    isLoading: desc.isLoading || uri.isLoading,
    refetch: () => {
      desc.refetch();
      uri.refetch();
    },
  };
}
