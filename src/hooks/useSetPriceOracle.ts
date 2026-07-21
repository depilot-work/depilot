"use client";

import { useWriteContract, useWaitForTransactionReceipt, useReadContract } from "wagmi";
import type { Address } from "viem";
import { StableLPManagerAbi } from "@abi/index";
import type { SupportedChainId } from "@config/chains";

// Read + set the manager's operator-swap price oracle (BaseLPManager.priceOracle / setPriceOracle,
// owner-only). priceOracle is a base selector shared by both products, so StableLPManagerAbi suffices.
export function useSetPriceOracle(manager: Address | undefined, chainId?: number) {
  const cid = chainId as SupportedChainId | undefined;
  const wired = useReadContract({
    abi: StableLPManagerAbi,
    address: manager,
    functionName: "priceOracle",
    chainId: cid,
    query: { enabled: !!manager },
  });

  const { writeContract, data: hash, isPending, error, reset } = useWriteContract();
  const receipt = useWaitForTransactionReceipt({ hash, chainId: cid });

  function setPriceOracle(oracle: Address) {
    if (!manager) return;
    writeContract({ abi: StableLPManagerAbi, address: manager, functionName: "setPriceOracle", args: [oracle], chainId: cid });
  }

  return {
    current: wired.data as Address | undefined,
    refetchCurrent: wired.refetch,
    setPriceOracle,
    hash,
    isPending,
    isConfirming: receipt.isLoading,
    isConfirmed: receipt.isSuccess,
    error,
    reset,
  };
}
