"use client";

import { useQueryClient } from "@tanstack/react-query";
import type { Address, Hex } from "viem";
import { useAccount, useSignTypedData, useSwitchChain } from "wagmi";
import type { SupportedChainId } from "@config/chains";
import { BIND_TYPES, watchDomain } from "@/lib/watch";
import { postBind } from "@/lib/watchApi";

/**
 * Sign a `Bind` (task_234): "these positions of my manager follow this strategy", stored by the Watcher
 * service so every browser shows it. No positions forgets it. One signature on the manager's chain, no gas.
 */
export function useBindStrategy(chainId: number, manager: Address) {
  const { chainId: walletChain } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const { signTypedDataAsync } = useSignTypedData();
  const qc = useQueryClient();
  return async (strategyId: string, salts: readonly string[]) => {
    if (walletChain !== chainId) await switchChainAsync({ chainId: chainId as SupportedChainId });
    const issuedAt = Math.floor(Date.now() / 1000);
    const message = { manager, strategy: strategyId, positions: salts as Hex[], issuedAt: BigInt(issuedAt) };
    const signature = await signTypedDataAsync({ domain: watchDomain(chainId), types: BIND_TYPES, primaryType: "Bind", message });
    await postBind({ chainId, message: { ...message, issuedAt: String(issuedAt) }, signature });
    await qc.invalidateQueries({ queryKey: ["watches", chainId, manager.toLowerCase()] });
  };
}

/** A wallet or service error, as a line for the person. */
export const signError = (e: unknown) => {
  const m = (e as { shortMessage?: string; message?: string }).shortMessage ?? (e as Error).message ?? String(e);
  return /rejected|denied/i.test(m) ? "Cancelled in the wallet." : m;
};
