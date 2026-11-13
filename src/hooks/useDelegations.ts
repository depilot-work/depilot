"use client";

import { useQuery } from "@tanstack/react-query";
import { getPublicClient } from "wagmi/actions";
import type { Address } from "viem";
import { SUPPORTED_CHAINS } from "@config/chains";
import { wagmiConfig } from "@/lib/wagmi";
import { parseDelegation, type ChainDelegation } from "@/lib/delegation7702";

// EIP-7702 delegation of the connected address on every chain the app knows (task_253): one eth_getCode
// per chain through the same-origin RPC proxy, kept for five minutes. Every chain, not only the
// wallet's: an authorization signed with chain_id 0 delegates the address everywhere at once.
export function useDelegations(address: Address | undefined) {
  return useQuery({
    queryKey: ["delegation7702", address],
    enabled: !!address,
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: true,
    retry: false,
    queryFn: async (): Promise<ChainDelegation[]> =>
      Promise.all(
        SUPPORTED_CHAINS.map(async ({ id }): Promise<ChainDelegation> => {
          try {
            const client = getPublicClient(wagmiConfig, { chainId: id });
            const code = await client.getCode({ address: address! });
            const delegate = parseDelegation(code);
            return delegate ? { chainId: id, delegate } : { chainId: id };
          } catch {
            return { chainId: id, error: true };
          }
        }),
      ),
  });
}
