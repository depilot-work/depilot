"use client";

import { useReadContract } from "wagmi";
import type { Hex } from "viem";
import { StateViewAbi } from "@/lib/abi/stateView";
import { deploymentAddresses } from "@/lib/contracts";
import type { SupportedChainId } from "@config/chains";

// Live pool price via StateView.getSlot0(poolId). Returns hasSource=false when no StateView
// address is configured for the chain (then allocate falls back to manual minLiquidity).
export function usePoolSlot0(poolId: Hex | undefined, chainId?: number) {
  const stateView = chainId !== undefined ? deploymentAddresses(chainId).stateView : undefined;
  const q = useReadContract({
    abi: StateViewAbi,
    address: stateView,
    functionName: "getSlot0",
    args: poolId ? [poolId] : undefined,
    chainId: chainId as SupportedChainId | undefined,
    query: { enabled: !!stateView && !!poolId },
  });
  const data = q.data as readonly [bigint, number, number, number] | undefined;
  return {
    hasSource: !!stateView,
    sqrtPriceX96: data?.[0],
    tick: data?.[1],
    isLoading: q.isLoading,
    error: q.error,
  };
}
