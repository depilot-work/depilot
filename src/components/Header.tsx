"use client";

import { useEffect, useRef } from "react";
import { useAccount, useConnect, useDisconnect } from "wagmi";
import { SiteBrand, headerClass } from "@/components/SiteBrand";
import { AccountMenu } from "@/components/AccountMenu";
import { NetworkSelector } from "@/components/NetworkSelector";
import { track } from "@/lib/analytics";

export function Header() {
  const { address, isConnected, connector, chainId } = useAccount();
  const { connect, connectors, isPending } = useConnect();
  const { disconnect } = useDisconnect();

  const injected = connectors.find((c) => c.type === "injected") ?? connectors[0];

  // Analytics: emit on the connect/disconnect state transition (no wallet address is sent).
  const wasConnected = useRef(false);
  useEffect(() => {
    if (isConnected && !wasConnected.current) track("wallet_connect", { connector: connector?.type, chain_id: chainId });
    else if (!isConnected && wasConnected.current) track("wallet_disconnect", { chain_id: chainId });
    wasConnected.current = isConnected;
  }, [isConnected, connector, chainId]);

  return (
    <header className={headerClass}>
      <SiteBrand />

      <nav aria-label="Main" className="flex items-center gap-1.5 sm:gap-2.5">
        <NetworkSelector />

        {isConnected && address ? (
          <AccountMenu address={address} chainId={chainId} onDisconnect={() => disconnect()} />
        ) : (
          <button className="btn-accent" disabled={isPending || !injected} onClick={() => injected && connect({ connector: injected })}>
            {isPending ? "Connecting…" : "Connect"}
          </button>
        )}
      </nav>
    </header>
  );
}
