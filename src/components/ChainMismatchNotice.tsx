"use client";

import { useAccount, useChainId, useSwitchChain } from "wagmi";
import { CHAIN_BY_ID, type SupportedChainId } from "@config/chains";
import { ChainIcon } from "@/components/ChainIcon";
import { Notice } from "@/components/ui/Notice";

/**
 * Shown when the manager being viewed lives on a different chain than the wallet is connected to.
 *
 * This became reachable once the manager list went cross-chain: you can now open a manager on any
 * chain you own one on, from wherever your wallet happens to be. Reads still work — every read is
 * issued against the manager's chain explicitly — but writes go to the wallet's chain, so allocate,
 * deposit, withdraw and the operator actions would fail. Say so before the failure, and offer the
 * switch rather than making the user find the network picker.
 */
export function ChainMismatchNotice({ chainId }: { chainId: number }) {
  const { isConnected } = useAccount();
  const walletChain = useChainId();
  const { switchChain, isPending } = useSwitchChain();

  if (!isConnected || walletChain === chainId) return null;
  const target = CHAIN_BY_ID[chainId];
  const current = CHAIN_BY_ID[walletChain];

  return (
    <Notice tone="warn" title="This manager is on another network">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-2">
        <span>
          Your wallet is on {current?.name ?? `chain ${walletChain}`}, but this manager lives on{" "}
          {target?.name ?? `chain ${chainId}`}. You can look around, but depositing, allocating and
          withdrawing need the wallet on the same network.
        </span>
        {target && (
          <button
            className="btn-soft inline-flex items-center gap-1.5 px-2.5 py-1 text-[11.5px]"
            disabled={isPending}
            onClick={() => switchChain({ chainId: chainId as SupportedChainId })}
          >
            <ChainIcon id={chainId} size={13} />
            {isPending ? "Switching…" : `Switch to ${target.name}`}
          </button>
        )}
      </div>
    </Notice>
  );
}
