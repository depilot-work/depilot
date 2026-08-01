"use client";

import { useReadContracts } from "wagmi";
import type { Hex } from "viem";
import { StateViewAbi } from "@/lib/abi/stateView";
import { deploymentAddresses } from "@/lib/contracts";
import type { SupportedChainId } from "@config/chains";

// Live per-pool state (liquidity + current tick) via StateView, batched into one multicall. The
// Allocate "Optimize" button weights the idle split by liquidity, and both Optimize and the row
// guard use the tick to detect pools whose configured range no longer contains the live price.
// Returns hasSource=false when no StateView is configured for the chain.
export function usePoolsLiquidity(poolIds: readonly (Hex | undefined)[], chainId?: number) {
  const stateView = chainId !== undefined ? deploymentAddresses(chainId).stateView : undefined;
  const ids = poolIds.filter((id): id is Hex => !!id);
  const cid = chainId as SupportedChainId | undefined;

  // Two reads per pool: [getLiquidity, getSlot0], interleaved.
  const q = useReadContracts({
    contracts: ids.flatMap(
      (id) =>
        [
          { abi: StateViewAbi, address: stateView, functionName: "getLiquidity", args: [id], chainId: cid },
          { abi: StateViewAbi, address: stateView, functionName: "getSlot0", args: [id], chainId: cid },
        ] as const,
    ),
    query: { enabled: !!stateView && ids.length > 0 },
  });

  const liquidity: Record<string, bigint> = {};
  const ticks: Record<string, number> = {};
  // getSlot0 already returns the sqrt price alongside the tick, and it was being dropped — every
  // AllocRow then re-read the same slot0 one pool at a time. Keep both halves of the answer.
  const sqrtPrices: Record<string, bigint> = {};
  if (q.data) {
    ids.forEach((id, i) => {
      const key = id.toLowerCase();
      liquidity[key] = (q.data![i * 2]?.result as bigint | undefined) ?? 0n;
      const slot0 = q.data![i * 2 + 1]?.result as readonly [bigint, number, number, number] | undefined;
      if (slot0) {
        ticks[key] = slot0[1];
        sqrtPrices[key] = slot0[0];
      }
    });
  }

  return { hasSource: !!stateView, liquidity, ticks, sqrtPrices, isLoading: q.isLoading };
}
