"use client";

import { useQuery } from "@tanstack/react-query";
import { usePublicClient, useAccount, useChainId } from "wagmi";
import type { Address } from "viem";
import { deploymentAddresses, factoryFromBlock, knownImpls } from "@/lib/contracts";
import { fetchManagers, filterByCurrentOwner } from "@/lib/data/managers";
import type { Product } from "@/lib/product";

// Lists the managers the connected account owns.
//
// Two sources, in order:
//   1. the Envelop oracle via /api/managers — one request, and it answers for EVERY indexed chain,
//      so the list is not limited to the chain the wallet happens to be on;
//   2. failing that, the factory log scan on the connected chain only — every EnvelopV2Deployment
//      since the factory's deploy block, because the event carries no owner topic. That is 279
//      `eth_getLogs` on Arbitrum and grows ~35/day, so it is the fallback, not the plan.
//
// The fallback is deliberately single-chain: running it across five chains would multiply the very
// cost it exists to survive. So `source: "logs"` also means "this list only covers the current
// chain", which the UI says out loud rather than implying the wallet owns nothing elsewhere.

export type ManagerSource = "oracle" | "logs";
export type OwnedManager = { chainId: number; manager: Address; product?: Product };
export type ManagersResult = { managers: OwnedManager[]; source: ManagerSource };

type RouteResponse = {
  source: "oracle" | "unsupported";
  managers?: { chainId: number; manager: Address; product?: Product }[];
};

/** The oracle's answer, or null when it could not serve the request and the scan should run. */
async function fromOracle(owner: Address): Promise<OwnedManager[] | null> {
  try {
    const res = await fetch(`/api/managers?owner=${owner}`);
    if (!res.ok) return null;
    const json = (await res.json()) as RouteResponse;
    if (json.source !== "oracle" || !json.managers) return null;
    return json.managers.map((m) => ({ chainId: m.chainId, manager: m.manager, product: m.product }));
  } catch {
    return null; // offline / route down → fall back to the scan
  }
}

export function useManagers() {
  const { address } = useAccount();
  const chainId = useChainId();
  const client = usePublicClient();
  const { factory } = deploymentAddresses(chainId);

  return useQuery<ManagersResult>({
    // The oracle answer is chain-independent, but the fallback is not, so the chain stays in the key.
    queryKey: ["managers", chainId, address, factory],
    enabled: !!client && !!address,
    queryFn: async () => {
      const viaOracle = await fromOracle(address!);
      if (viaOracle) return { managers: viaOracle, source: "oracle" };

      if (!factory) return { managers: [], source: "logs" };
      // Every implementation the factory has ever deployed on this chain, not only the current pair:
      // a redeploy leaves existing managers on the implementation they were cloned from, and filtering
      // by the newest pair alone would empty this list for everyone who already owns a manager.
      const { stable, volatile } = knownImpls(chainId);
      const implFilter = [...stable, ...volatile];
      const found = await fetchManagers(client!, factory, {
        fromBlock: factoryFromBlock(chainId),
        implFilter: implFilter.length ? implFilter : undefined,
      });
      const mine = await filterByCurrentOwner(client!, found, address!);
      return { managers: mine.map((m) => ({ chainId, manager: m.manager, product: m.product })), source: "logs" };
    },
    staleTime: 30_000,
  });
}
