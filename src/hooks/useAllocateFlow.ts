"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { getAddress, type Address, type Hex } from "viem";
import { usePublicClient } from "wagmi";
import { deploymentAddresses } from "@/lib/contracts";
import { useAllocate } from "@/hooks/useAllocate";
import { useOnConfirmed } from "@/hooks/useOnConfirmed";
import { useRefreshManager } from "@/hooks/useRefreshManager";
import { useToast } from "@/components/ui/Toast";
import { decodeTransferFlows, type Flow } from "@/lib/tx/transfers";
import { track } from "@/lib/analytics";
import type { SupportedChainId } from "@config/chains";

export type AllocResultData = { deployed: Flow[]; returned: Flow[] };

/**
 * Owns the allocate transaction lifecycle: fires the write, and once it confirms tracks the event,
 * toasts, and decodes the receipt into a net deployed/returned breakdown. `tracking` is read fresh
 * at confirm time (useOnConfirmed holds the callback in a ref), so pass the current plan totals.
 */
export function useAllocateFlow(
  manager: Address,
  chainId: number,
  base: string,
  tracking: { positions: number; usdTotal: number; mode: "auto" | "single" },
) {
  const router = useRouter();
  const toast = useToast();
  const refreshManager = useRefreshManager(manager, chainId);
  // The MANAGER's chain, not whichever the wallet is on: the receipt lives where the tx was sent.
  const client = usePublicClient({ chainId: chainId as SupportedChainId });
  // The whole status, not a hand-picked few: picking dropped `reverted`, so a mined revert here could
  // not reach the page even once the receipt observer reported it (audit 2026-09 R1).
  const { allocate, allocateFrom, ...status } = useAllocate(manager, chainId);
  const { hash, isConfirmed } = status;
  const [result, setResult] = useState<AllocResultData | null>(null);

  // Decode the allocate tx: net deployed (manager→PoolManager) minus residual returned (PoolManager→manager).
  // Declared before the confirm callback that calls it so the reference is not a forward one.
  async function buildAllocResult(h: Hex) {
    const pm = deploymentAddresses(chainId).poolManager;
    if (!client || !pm) {
      router.push(base);
      return;
    }
    const PM = getAddress(pm);
    const MGR = getAddress(manager);
    let prov: Record<string, bigint>, ret: Record<string, bigint>;
    try {
      const r = await client.getTransactionReceipt({ hash: h });
      ({ deployed: prov, returned: ret } = decodeTransferFlows(r.logs, {
        deployed: { from: MGR, to: PM },
        returned: { from: PM, to: MGR },
      }));
    } catch {
      router.push(base);
      return;
    }
    const tokens = new Set([...Object.keys(prov), ...Object.keys(ret)]);
    const deployed: Flow[] = [];
    const returned: Flow[] = [];
    tokens.forEach((t) => {
      const net = (prov[t] ?? 0n) - (ret[t] ?? 0n);
      if (net > 0n) deployed.push({ token: t as Address, value: net });
      const rr = ret[t] ?? 0n;
      if (rr > 0n) returned.push({ token: t as Address, value: rr });
    });
    setResult({ deployed, returned });
  }

  useOnConfirmed(isConfirmed && !!hash, () => {
    track("allocate", {
      chain_id: chainId,
      positions: tracking.positions,
      usd_total: tracking.usdTotal,
      mode: tracking.mode,
    });
    toast("Allocation submitted");
    refreshManager(status.blockNumber);
    void buildAllocResult(hash!);
  });

  return { allocate, allocateFrom, ...status, result, dismissResult: () => setResult(null) };
}
