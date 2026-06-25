"use client";

import { useReadContract } from "wagmi";
import type { Address } from "viem";
import { UniLensAbi } from "@abi/index";
import { deploymentAddresses } from "@/lib/contracts";
import type { SupportedChainId } from "@config/chains";
import type { PositionView } from "@/lib/types";

// UniLens.positions(manager) — full open-position portfolio, each valued live.
export function usePortfolio(manager?: Address, chainId?: number) {
  const lens = chainId !== undefined ? deploymentAddresses(chainId).lens : undefined;
  const q = useReadContract({
    abi: UniLensAbi,
    address: lens,
    functionName: "positions",
    args: manager ? [manager] : undefined,
    chainId: chainId as SupportedChainId | undefined,
    query: { enabled: !!lens && !!manager, refetchInterval: 30_000 },
  });
  return { ...q, data: q.data as readonly PositionView[] | undefined };
}
