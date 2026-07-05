"use client";

import { useReadContracts } from "wagmi";
import type { Hex } from "viem";
import { StateViewAbi } from "@/lib/abi/stateView";
import { deploymentAddresses } from "@/lib/contracts";
import type { SupportedChainId } from "@config/chains";

// Live per-pool liquidity via StateView.getLiquidity(poolId), batched into one multicall. Used by
// the Allocate "Optimize" button to weight the idle split toward deeper pools. Returns hasSource=false
// when no StateView is configured for the chain (then Optimize falls back to equal weights).
export function usePoolsLiquidity(poolIds: readonly (Hex | undefined)[], chainId?: number) {
  const stateView = chainId !== undefined ? deploymentAddresses(chainId).stateView : undefined;
  const ids = poolIds.filter((id): id is Hex => !!id);
  const cid = chainId as SupportedChainId | undefined;

  const q = useReadContracts({
    contracts: ids.map(
      (id) => ({ abi: StateViewAbi, address: stateView, functionName: "getLiquidity", args: [id], chainId: cid }) as const,
    ),
    query: { enabled: !!stateView && ids.length > 0 },
  });

  const liquidity: Record<string, bigint> = {};
  if (q.data) {
    ids.forEach((id, i) => {
      liquidity[id.toLowerCase()] = (q.data![i]?.result as bigint | undefined) ?? 0n;
    });
  }

  return { hasSource: !!stateView, liquidity, isLoading: q.isLoading };
}
