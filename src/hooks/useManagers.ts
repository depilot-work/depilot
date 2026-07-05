"use client";

import { useQuery } from "@tanstack/react-query";
import { usePublicClient, useAccount, useChainId } from "wagmi";
import { deploymentAddresses, factoryFromBlock } from "@/lib/contracts";
import { fetchManagersByOwner, filterByCurrentOwner, type DiscoveredManager } from "@/lib/data/managers";

// Lists the connected account's managers on the current chain (getLogs fallback).
// Swap the queryFn for the Ponder endpoint in PLAN.md step 9 without touching callers.
export function useManagers() {
  const { address } = useAccount();
  const chainId = useChainId();
  const client = usePublicClient();
  const { factory } = deploymentAddresses(chainId);

  return useQuery<DiscoveredManager[]>({
    queryKey: ["managers", chainId, address, factory],
    enabled: !!client && !!address && !!factory,
    queryFn: async () => {
      const found = await fetchManagersByOwner(client!, factory!, address!, {
        fromBlock: factoryFromBlock(chainId),
      });
      // Re-verify current ownerOf(1): drop managers transferred away or burned to the dead address.
      return filterByCurrentOwner(client!, found, address!);
    },
    staleTime: 30_000,
  });
}
