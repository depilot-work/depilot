"use client";

import type { Address } from "viem";
import { useAccount } from "wagmi";
import { useManagerInfo } from "@/hooks/useManagerInfo";
import { usePortfolio } from "@/hooks/usePortfolio";
import { useTokenMetas } from "@/hooks/useTokenMetas";
import { usePricesUsd } from "@/hooks/usePricesUsd";
import { useProduct } from "@/hooks/useProduct";
import { idleUsd as calcIdleUsd, positionsTvl } from "@/lib/valuation";

/**
 * Composes the two manager reads (info + portfolio) that almost every manager
 * screen fetches together, plus the token-decimals lookup and the derived
 * USD valuations, so pages don't re-implement the same reduces and the
 * `isOwner` check. Individual query objects stay reachable via the returned
 * `refetch` (portfolio) for the post-tx refresh pattern.
 */
export function useManagerView(manager?: Address, chainId?: number) {
  const { address } = useAccount();
  const infoQuery = useManagerInfo(manager, chainId);
  const positionsQuery = usePortfolio(manager, chainId);
  const info = infoQuery.data;
  const positions = positionsQuery.data;
  const { get } = useTokenMetas(info?.managedStables, chainId);
  const { get: priceGet } = usePricesUsd(chainId);
  const { product } = useProduct(manager, chainId);

  const isOwner = !!address && !!info && address.toLowerCase() === info.owner.toLowerCase();
  const idleUsd = calcIdleUsd(info?.managedStables, info?.idleBalances, get, priceGet);
  const tvl = idleUsd + positionsTvl(positions, get, priceGet);

  return { info, positions, isOwner, idleUsd, tvl, get, priceGet, product, refetch: positionsQuery.refetch };
}
