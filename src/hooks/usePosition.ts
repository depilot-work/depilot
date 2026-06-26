"use client";

import { useReadContract } from "wagmi";
import type { Address, Hex } from "viem";
import { UniLensAbi } from "@abi/index";
import { deploymentAddresses } from "@/lib/contracts";
import type { SupportedChainId } from "@config/chains";
import type { PositionView } from "@/lib/types";

// Single position by (manager, salt) via UniLens.position. Mirrors useManagerInfo's shape.
export function usePosition(manager?: Address, salt?: Hex, chainId?: number) {
  const lens = chainId !== undefined ? deploymentAddresses(chainId).lens : undefined;
  const q = useReadContract({
    abi: UniLensAbi,
    address: lens,
    functionName: "position",
    args: manager && salt ? [manager, salt] : undefined,
    chainId: chainId as SupportedChainId | undefined,
    query: { enabled: !!lens && !!manager && !!salt },
  });
  return { ...q, data: q.data as PositionView | undefined };
}
