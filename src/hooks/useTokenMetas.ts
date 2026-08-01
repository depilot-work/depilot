"use client";

import { useReadContracts } from "wagmi";
import { erc20Abi, type Address } from "viem";
import type { SupportedChainId } from "@config/chains";
import { isNative, type TokenMeta } from "@/lib/types";

// Resolves symbol/decimals for a set of currency addresses (native => ETH/18) in one multicall.
export function useTokenMetas(addresses: readonly Address[] | undefined, chainId?: number) {
  const list = addresses ?? [];
  const erc20s = list.filter((a) => !isNative(a));

  const cid = chainId as SupportedChainId | undefined;
  const contracts = erc20s.flatMap((address) => [
    { abi: erc20Abi, address, functionName: "symbol", chainId: cid } as const,
    { abi: erc20Abi, address, functionName: "decimals", chainId: cid } as const,
  ]);

  const q = useReadContracts({
    contracts,
    query: { enabled: erc20s.length > 0, staleTime: Infinity },
  });

  // Deliberately NOT hand-memoized. Callers pass `get` into useMemo dependency arrays (useAvgApr
  // weights a whole portfolio behind one), so it does need a stable identity — but a manual
  // useMemo/useCallback here cannot express that: `list` and `erc20s` are rebuilt every render, so
  // the deps would have to be a content hash, which the React Compiler then cannot verify
  // (react-hooks/preserve-manual-memoization). The compiler, now enabled in next.config.mjs, derives
  // the memoization from the real reactive inputs instead — which is exactly the case it exists for.
  const metas = new Map<string, TokenMeta>();
  for (const a of list) {
    if (isNative(a)) metas.set(a.toLowerCase(), { address: a, symbol: "ETH", decimals: 18, isNative: true });
  }
  if (q.data) {
    erc20s.forEach((address, i) => {
      const symbol = (q.data![i * 2]?.result as string | undefined) ?? "?";
      const decimals = (q.data![i * 2 + 1]?.result as number | undefined) ?? 18;
      metas.set(address.toLowerCase(), { address, symbol, decimals, isNative: false });
    });
  }

  const get = (a: Address): TokenMeta =>
    metas.get(a.toLowerCase()) ?? { address: a, symbol: "?", decimals: 18, isNative: isNative(a) };

  return { metas, get, isLoading: q.isLoading };
}
