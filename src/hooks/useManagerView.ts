"use client";

import { useMemo } from "react";
import type { Address } from "viem";
import { useAccount } from "wagmi";
import { useManagerInfo } from "@/hooks/useManagerInfo";
import { usePortfolio } from "@/hooks/usePortfolio";
import { useTokenMetas } from "@/hooks/useTokenMetas";
import { usePricesUsd } from "@/hooks/usePricesUsd";
import { useProduct } from "@/hooks/useProduct";
import { idleView } from "@/lib/managerView";
import { idleUsd as calcIdleUsd, positionsTvl } from "@/lib/valuation";

/**
 * Composes the two manager reads (info + portfolio) that almost every manager
 * screen fetches together, plus the token-decimals lookup and the derived
 * USD valuations, so pages don't re-implement the same reduces and the
 * `isOwner` check. Individual query objects stay reachable via the returned
 * `refetch` (portfolio) for the post-tx refresh pattern.
 *
 * `poll` is forwarded to usePortfolio and is off by default — see the note there on why the manager
 * LIST must not poll once per card.
 */
export function useManagerView(manager?: Address, chainId?: number, opts: { poll?: boolean } = {}) {
  const { address } = useAccount();
  const infoQuery = useManagerInfo(manager, chainId, { live: opts.poll });
  const positionsQuery = usePortfolio(manager, chainId, { poll: opts.poll });
  const info = infoQuery.data;
  const positions = positionsQuery.data;
  // Union of managed stables + unmanaged idle (idleExtra) — for the idle panel, TVL and token metas.
  const idle = useMemo(() => idleView(info), [info]);
  const { get } = useTokenMetas(idle.tokens, chainId);
  const { get: priceGet } = usePricesUsd(chainId);
  const { product } = useProduct(manager, chainId);

  const isOwner = !!address && !!info && address.toLowerCase() === info.owner.toLowerCase();
  const idleUsd = calcIdleUsd(idle.tokens, idle.balances, get, priceGet);
  const tvl = idleUsd + positionsTvl(positions, get, priceGet);

  const refetch = () => {
    infoQuery.refetch();
    positionsQuery.refetch();
  };
  return { info, positions, idle, isOwner, idleUsd, tvl, get, priceGet, product, refetch };
}
