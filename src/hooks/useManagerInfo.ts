"use client";

import { useReadContract } from "wagmi";
import type { Address } from "viem";
import { UniLensAbi } from "@abi/index";
import { deploymentAddresses } from "@/lib/contracts";
import type { SupportedChainId } from "@config/chains";
import type { ManagerView } from "@/lib/types";

// UniLens.managerInfo(manager) — owner, fee/treasury, managed stables + idle balances, pools.
export function useManagerInfo(manager?: Address, chainId?: number) {
  const lens = chainId !== undefined ? deploymentAddresses(chainId).lens : undefined;
  const q = useReadContract({
    abi: UniLensAbi,
    address: lens,
    functionName: "managerInfo",
    args: manager ? [manager] : undefined,
    chainId: chainId as SupportedChainId | undefined,
    query: { enabled: !!lens && !!manager },
  });
  return { ...q, data: q.data as ManagerView | undefined };
}
