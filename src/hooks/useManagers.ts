"use client";

import { useQuery } from "@tanstack/react-query";
import { usePublicClient, useAccount, useChainId } from "wagmi";
import type { Address } from "viem";
import { deploymentAddresses, factoryFromBlock } from "@/lib/contracts";
import {
  fetchManagers,
  filterByCurrentOwner,
  filterToManagers,
  type DiscoveredManager,
} from "@/lib/data/managers";

// Lists the connected account's managers on the current chain.
//
// Two sources, in order:
//   1. the Envelop wNFT oracle via /api/managers/<chainId> — one request;
//   2. failing that, the factory log scan — every EnvelopV2Deployment since the factory's deploy
//      block, because the event carries no owner topic. That is 279 `eth_getLogs` calls on Arbitrum
//      and grows ~35/day, so it is the fallback, not the plan.
//
// The route answers `unsupported` for a chain the oracle does not index (Unichain and Base today)
// and for any upstream failure — exactly when the scan should run. An *empty* oracle answer is a
// real result and is used as-is: treating it as failure would send every wallet that owns nothing
// through the full scan for no reason.

export type ManagerSource = "oracle" | "logs";
export type ManagersResult = { managers: DiscoveredManager[]; source: ManagerSource };

type RouteResponse = {
  source: "oracle" | "unsupported";
  managers?: { manager: Address; product?: DiscoveredManager["product"]; blockNumber?: string }[];
};

/** The oracle's answer, or null when it cannot serve this chain/request and the scan should run. */
async function fromOracle(chainId: number, owner: Address): Promise<DiscoveredManager[] | null> {
  try {
    const res = await fetch(`/api/managers/${chainId}?owner=${owner}`);
    if (!res.ok) return null;
    const json = (await res.json()) as RouteResponse;
    if (json.source !== "oracle" || !json.managers) return null;
    return json.managers.map((m) => ({
      ...m,
      blockNumber: m.blockNumber === undefined ? undefined : BigInt(m.blockNumber),
    }));
  } catch {
    return null; // offline / route down → fall back to the scan
  }
}

export function useManagers() {
  const { address } = useAccount();
  const chainId = useChainId();
  const client = usePublicClient();
  const { factory, impl, volatileImpl } = deploymentAddresses(chainId);

  return useQuery<ManagersResult>({
    queryKey: ["managers", chainId, address, factory],
    enabled: !!client && !!address && !!factory,
    queryFn: async () => {
      const viaOracle = await fromOracle(chainId, address!);
      if (viaOracle) {
        // The oracle answers "wNFT-721 this wallet owns", a superset — confirm each really is one of
        // ours (and pick up the product tag where it reported none). Batches into one multicall.
        return { managers: await filterToManagers(client!, viaOracle), source: "oracle" };
      }

      // Fallback: scan all deployments (optionally pruned to the known impls), then re-verify
      // current ownerOf(1) to keep only this wallet's managers.
      const implFilter = [impl, volatileImpl].filter((a): a is NonNullable<typeof a> => !!a);
      const found = await fetchManagers(client!, factory!, {
        fromBlock: factoryFromBlock(chainId),
        implFilter: implFilter.length ? implFilter : undefined,
      });
      return { managers: await filterByCurrentOwner(client!, found, address!), source: "logs" };
    },
    staleTime: 30_000,
  });
}
