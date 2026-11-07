"use client";

import { useMemo } from "react";
import { useReadContracts } from "wagmi";
import type { Address } from "viem";
import { UniLensAbi } from "@abi/index";
import { deploymentAddresses } from "@/lib/contracts";
import {
  strategyManagerMatches,
  type OwnedManagerConfig,
  type StrategyManagerMatch,
  type StrategyTemplate,
} from "@/lib/strategyTemplate";
import type { OwnedManager } from "@/hooks/useManagers";
import type { SupportedChainId } from "@config/chains";

export type StrategyManagers = { status: "idle" | "loading" | "ready"; matches: StrategyManagerMatch[] };

// /app?strategy=<slug> (task_229): before the wizard opens, the managers the wallet already owns that the
// strategy can run on. One UniLens.managerConfig per owned manager on the strategy's network, batched
// into a single multicall on that network — the wallet's own network does not matter for a read.
// A manager whose read fails is left out: it is offered nowhere, and "create new" stays available.
export function useStrategyManagers(
  template: StrategyTemplate | undefined,
  owned: readonly OwnedManager[] | undefined,
): StrategyManagers {
  const chainId = template?.chainId;
  const lens = chainId !== undefined ? (deploymentAddresses(chainId).lens as Address | undefined) : undefined;
  const candidates = useMemo(
    () => (owned ?? []).filter((m) => m.chainId === chainId && (!m.product || m.product === template?.product)),
    [owned, chainId, template?.product],
  );
  const reads = useReadContracts({
    contracts: candidates.map((m) => ({
      abi: UniLensAbi,
      address: lens,
      functionName: "managerConfig",
      args: [m.manager, []],
      chainId: chainId as SupportedChainId,
    })),
    query: { enabled: !!template && !!lens && candidates.length > 0 },
  });

  return useMemo<StrategyManagers>(() => {
    if (!template || !owned) return { status: template ? "loading" : "idle", matches: [] };
    if (!lens || candidates.length === 0) return { status: "ready", matches: [] };
    if (!reads.data) return { status: reads.isError ? "ready" : "loading", matches: [] };
    const configs: OwnedManagerConfig[] = [];
    reads.data.forEach((r, i) => {
      if (r.status !== "success") return;
      const c = r.result as unknown as Omit<OwnedManagerConfig, "manager">;
      configs.push({
        manager: candidates[i].manager,
        name: c.name,
        oracleType: c.oracleType,
        managed: c.managed,
        pools: c.pools,
      });
    });
    return { status: "ready", matches: strategyManagerMatches(template, configs) };
  }, [template, owned, lens, candidates, reads.data, reads.isError]);
}
