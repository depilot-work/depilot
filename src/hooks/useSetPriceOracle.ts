"use client";

import { useReadContract } from "wagmi";
import type { Address } from "viem";
import { useTxStatus } from "@/hooks/useTxStatus";
import { StableLPManagerAbi } from "@abi/index";

// Read + set the manager's operator-swap price oracle (BaseLPManager.priceOracle / setPriceOracle,
// owner-only). priceOracle is a base selector shared by both products, so StableLPManagerAbi suffices.
export function useSetPriceOracle(manager: Address | undefined, chainId?: number) {
  const { writeContract, cid, status } = useTxStatus(chainId);
  const wired = useReadContract({
    abi: StableLPManagerAbi,
    address: manager,
    functionName: "priceOracle",
    chainId: cid,
    query: { enabled: !!manager },
  });

  function setPriceOracle(oracle: Address) {
    if (!manager) return;
    writeContract({ abi: StableLPManagerAbi, address: manager, functionName: "setPriceOracle", args: [oracle], chainId: cid });
  }

  return {
    current: wired.data as Address | undefined,
    refetchCurrent: wired.refetch,
    setPriceOracle,
    ...status,
  };
}
