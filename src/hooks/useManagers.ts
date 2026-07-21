"use client";

import { useQuery } from "@tanstack/react-query";
import { usePublicClient, useAccount, useChainId } from "wagmi";
import { deploymentAddresses, factoryFromBlock } from "@/lib/contracts";
import { fetchManagers, filterByCurrentOwner, type DiscoveredManager } from "@/lib/data/managers";

// Lists the connected account's managers on the current chain (getLogs fallback).
// Swap the queryFn for the Ponder endpoint in PLAN.md step 9 without touching callers.
export function useManagers() {
  const { address } = useAccount();
  const chainId = useChainId();
  const client = usePublicClient();
  const { factory, impl, volatileImpl } = deploymentAddresses(chainId);

  return useQuery<DiscoveredManager[]>({
    queryKey: ["managers", chainId, address, factory],
    enabled: !!client && !!address && !!factory,
    queryFn: async () => {
      // The EnvelopV2Deployment event has no owner topic — scan all deployments (optionally pruned to
      // the known impls), then re-verify current ownerOf(1) to keep only this wallet's managers.
      const implFilter = [impl, volatileImpl].filter((a): a is NonNullable<typeof a> => !!a);
      const found = await fetchManagers(client!, factory!, {
        fromBlock: factoryFromBlock(chainId),
        implFilter: implFilter.length ? implFilter : undefined,
      });
      return filterByCurrentOwner(client!, found, address!);
    },
    staleTime: 30_000,
  });
}
