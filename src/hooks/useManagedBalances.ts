"use client";

import { useBalance, useReadContracts } from "wagmi";
import { erc20Abi, type Address } from "viem";
import type { SupportedChainId } from "@config/chains";
import { isNative } from "@/lib/types";

// The connected wallet's balance of each currency (native via useBalance, ERC-20 via one multicall).
export function useManagedBalances(
  owner: Address | undefined,
  currencies: readonly Address[] | undefined,
  chainId?: number,
) {
  const cid = chainId as SupportedChainId | undefined;
  const list = currencies ?? [];
  const hasNative = list.some(isNative);
  const erc20s = list.filter((a) => !isNative(a));

  const native = useBalance({ address: hasNative ? owner : undefined, chainId: cid });

  const q = useReadContracts({
    contracts: erc20s.map(
      (address) =>
        ({ abi: erc20Abi, address, functionName: "balanceOf", args: owner ? [owner] : undefined, chainId: cid }) as const,
    ),
    query: { enabled: !!owner && erc20s.length > 0 },
  });

  const balances = new Map<string, bigint>();
  for (const a of list) if (isNative(a) && native.data) balances.set(a.toLowerCase(), native.data.value);
  if (q.data) {
    erc20s.forEach((address, i) => {
      const v = q.data![i]?.result as bigint | undefined;
      balances.set(address.toLowerCase(), v ?? 0n);
    });
  }

  const get = (a: Address): bigint => balances.get(a.toLowerCase()) ?? 0n;
  return { get, isLoading: q.isLoading || native.isLoading, refetch: () => { native.refetch(); q.refetch(); } };
}
