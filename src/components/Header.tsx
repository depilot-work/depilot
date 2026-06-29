"use client";

import Link from "next/link";
import { useAccount, useConnect, useDisconnect } from "wagmi";
import { APP_NAME, APP_TAGLINE, APP_VERSION } from "@config/app";
import { NetworkSelector } from "@/components/NetworkSelector";

function short(addr: string) {
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

export function Header() {
  const { address, isConnected } = useAccount();
  const { connect, connectors, isPending } = useConnect();
  const { disconnect } = useDisconnect();

  const injected = connectors.find((c) => c.type === "injected") ?? connectors[0];

  return (
    <header className="sticky top-0 z-40 flex items-center justify-between gap-6 border-b border-line bg-[rgba(10,12,16,.78)] px-7 py-4 backdrop-blur-[14px]">
      <Link href="/" className="flex items-center gap-2.5">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/envelop.svg" alt="Envelop" className="h-[34px] w-[34px]" />
        <div className="leading-tight">
          <div className="flex items-center gap-2">
            <span className="font-display text-[17px] font-bold text-accent">{APP_NAME}</span>
            <span className="num rounded-full border border-line2 px-1.5 py-0.5 text-[10px] text-tx3">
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
            {short(address)}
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
