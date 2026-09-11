"use client";

import { useReadContract } from "wagmi";
import type { Address } from "viem";
import { UniLensAbi } from "@abi/index";
import { deploymentAddresses } from "@/lib/contracts";
import type { SupportedChainId } from "@config/chains";
import type { PositionView } from "@/lib/types";

// UniLens.positions(manager) — full open-position portfolio, each valued live.
//
// `poll` is opt-in, and deliberately so. It used to be unconditional, which meant the manager LIST
// ran one 30s polling loop PER CARD — eight managers on /app is eight independent loops, and cards on
// different chains cannot even share a multicall. It is also the wrong behaviour mid-form: allocate
// and withdraw read this to size legs, and having the numbers move under the user while they type is
// worse than slightly stale. Those screens refetch explicitly once a tx confirms. Turn it on where
// live movement is the point — the manager's own Portfolio tab.
export function usePortfolio(manager?: Address, chainId?: number, opts: { poll?: boolean } = {}) {
  const lens = chainId !== undefined ? deploymentAddresses(chainId).lens : undefined;
  const q = useReadContract({
    abi: UniLensAbi,
    address: lens,
    functionName: "positions",
    args: manager ? [manager] : undefined,
    chainId: chainId as SupportedChainId | undefined,
    query: {
      enabled: !!lens && !!manager,
      refetchInterval: opts.poll ? 30_000 : false,
      // The interval does not tick while the tab is hidden, and the app turns TanStack's
      // refetch-on-focus off globally (providers.tsx). Between them, the one moment a user most
      // expects fresh numbers — coming back to the tab after acting somewhere else, through the agent
      // or another wallet — was the one moment nothing refetched, and the page kept showing the state
      // from before the transaction. Gated on the same flag as the polling, and for the same reason:
      // the manager's own page, never one refetch per card on the list. `staleTime` still applies, so
      // an alt-tab seconds after a read costs nothing.
      refetchOnWindowFocus: !!opts.poll,
    },
  });
  return { ...q, data: q.data as readonly PositionView[] | undefined };
}
