"use client";

import { useReadContract } from "wagmi";
import type { Address } from "viem";
import { StableLPManagerAbi } from "@abi/index";
import type { SupportedChainId } from "@config/chains";
import { productFromOracleType, type Product } from "@/lib/product";

// Resolve a manager's product (stable | volatile) by reading its ORACLE_TYPE() — a BaseLPManager view
// present on both products (3000 = stable, 3001 = volatile). Works on a cold direct link where the
// discovery-captured product isn't available.
export function useProduct(manager?: Address, chainId?: number) {
  const q = useReadContract({
    abi: StableLPManagerAbi,
    address: manager,
    functionName: "ORACLE_TYPE",
    chainId: chainId as SupportedChainId | undefined,
    query: { enabled: !!manager, staleTime: Infinity },
  });
  const product: Product | undefined = q.data !== undefined ? productFromOracleType(q.data as bigint) : undefined;
  return { product, isLoading: q.isLoading };
}
