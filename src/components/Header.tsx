"use client";

import { useEffect, useRef } from "react";
import { useAccount, useConnect, useDisconnect } from "wagmi";
import { SiteBrand, headerClass } from "@/components/SiteBrand";
import { AccountMenu } from "@/components/AccountMenu";
import { useDelegations } from "@/hooks/useDelegations";
import { walletKind } from "@/lib/delegation7702";
import { NetworkSelector } from "@/components/NetworkSelector";
import { track } from "@/lib/analytics";
import { connectTransition } from "@/lib/walletTransition";

export function Header() {
  const { address, isConnected, connector, chainId, status } = useAccount();
  const { connect, connectors, isPending } = useConnect();
  const { disconnect } = useDisconnect();
  const delegations = useDelegations(isConnected ? address : undefined);

  const injected = connectors.find((c) => c.type === "injected") ?? connectors[0];

  // Analytics: wallet_connect = the user connected a wallet in this tab (connecting → connected), not
  // wagmi's auto-reconnect on page load (reconnecting → connected). The first render is never a
  // transition: the ref starts at the current status. No wallet address is sent. See walletTransition.ts.
  const prevStatus = useRef(status);
  useEffect(() => {
    const event = connectTransition(prevStatus.current, status);
    prevStatus.current = status;
    if (event === "wallet_connect") track("wallet_connect", { connector: connector?.type, chain_id: chainId });
    else if (event === "wallet_disconnect") track("wallet_disconnect", { chain_id: chainId });
  }, [status, connector, chainId]);

  return (
    <header className={headerClass}>
      <SiteBrand />

      <nav aria-label="Main" className="flex items-center gap-1.5 sm:gap-2.5">
        <NetworkSelector />

        {isConnected && address ? (
          <AccountMenu
            address={address}
            chainId={chainId}
            onDisconnect={() => disconnect()}
            delegations={delegations.data}
            delegationsLoading={delegations.isFetching}
            wallet={walletKind(connector)}
            onRecheckDelegations={() => void delegations.refetch()}
          />
        ) : (
          <button className="btn-accent" disabled={isPending || !injected} onClick={() => injected && connect({ connector: injected })}>
            {isPending ? "Connecting…" : "Connect"}
          </button>
        )}
      </nav>
    </header>
  );
}
