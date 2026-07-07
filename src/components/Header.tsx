"use client";

import Link from "next/link";
import Image from "next/image";
import { useEffect, useRef } from "react";
import { useAccount, useConnect, useDisconnect } from "wagmi";
import { APP_NAME, APP_TAGLINE, APP_VERSION } from "@config/app";
import { NetworkSelector } from "@/components/NetworkSelector";
import { track } from "@/lib/analytics";
import { shortAddr } from "@/lib/format";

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
    <header className="sticky top-0 z-40 flex items-center justify-between gap-6 border-b border-line bg-[rgba(10,12,16,.78)] px-7 py-4 backdrop-blur-[14px]">
      <Link href="/" className="flex items-center gap-2.5">
        {/* Local /public logo — unoptimized: SVG is already a vector (skips the optimizer + its SVG guard). */}
        <Image src="/envelop.svg" alt="Envelop" width={34} height={34} className="h-[34px] w-[34px]" unoptimized />
        <div className="leading-tight">
          <div className="flex items-center gap-2">
            <span className="font-display text-[17px] font-bold text-accent">{APP_NAME}</span>
            <span className="num rounded-full border border-line2 px-1.5 py-0.5 text-[10px] text-tx2">
              v{APP_VERSION}
            </span>
          </div>
          <span className="hidden text-[12.5px] text-tx2 sm:block">{APP_TAGLINE}</span>
        </div>
      </Link>

      <nav aria-label="Main" className="flex items-center gap-2.5">
        <NetworkSelector />

        {isConnected && address ? (
          <button className="btn num inline-flex items-center gap-2" onClick={() => disconnect()} title="Disconnect" aria-label="Disconnect wallet">
            <span className="dot-live" />
            {shortAddr(address)}
          </button>
        ) : (
          <button className="btn-accent" disabled={isPending || !injected} onClick={() => injected && connect({ connector: injected })}>
            {isPending ? "Connecting…" : "Connect"}
          </button>
        )}
      </nav>
    </header>
  );
}
