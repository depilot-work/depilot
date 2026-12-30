"use client";

import { useEffect } from "react";
import { useAccount, useChainId, useConfig } from "wagmi";

/**
 * With no wallet, wagmi's "current chain" is just a UI preference — and its default is the first
 * entry of SUPPORTED_CHAINS (Unichain Sepolia, a testnet), not anything the page is about. On a
 * manager page that put a testnet in the header picker next to, say, an Arbitrum manager (task_330).
 *
 * So while nothing is connected, point wagmi's chain at the manager's chain. This only touches the
 * config's own state and never calls the connector: with a wallet (or one reconnecting) we do
 * nothing, and the wallet's chain plus ChainMismatchNotice remain the source of truth.
 *
 * It re-applies whenever the chain drifts while disconnected, because wagmi rehydrates the
 * persisted chain from storage after the first child effects have already run.
 */
export function FollowManagerChain({ chainId }: { chainId: number }) {
  const config = useConfig();
  const { status } = useAccount();
  const current = useChainId();

  useEffect(() => {
    if (status !== "disconnected" || current === chainId) return;
    if (!config.chains.some((c) => c.id === chainId)) return;
    const s = config.state;
    if (s.current || s.connections.size > 0) return;
    config.setState((x) => ({ ...x, chainId: chainId as typeof x.chainId }));
  }, [config, status, current, chainId]);

  return null;
}
