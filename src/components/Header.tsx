"use client";

import { useAccount, useChainId, useConnect, useDisconnect, useSwitchChain } from "wagmi";
import { SUPPORTED_CHAINS, type SupportedChainId } from "@config/chains";
import { useMode } from "@/mode/ModeProvider";
import { APP_NAME, APP_TAGLINE, APP_VERSION } from "@config/app";

function short(addr: string) {
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

export function Header() {
  const { address, isConnected } = useAccount();
  const { connect, connectors, isPending } = useConnect();
  const { disconnect } = useDisconnect();
  const chainId = useChainId();
  const { switchChain } = useSwitchChain();
  const { mode, toggle } = useMode();

  const injected = connectors.find((c) => c.type === "injected") ?? connectors[0];

  return (
    <header className="flex items-center justify-between border-b border-border px-4 py-3">
      <div className="flex items-center gap-2.5">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/envelop.svg" alt="" className="h-7 w-7" />
        <div className="leading-tight">
          <div className="flex items-center gap-1.5">
            <span className="font-sans text-base font-bold text-accent">{APP_NAME}</span>
            <span className="rounded-full border border-border px-1.5 py-0.5 text-[10px] text-muted">
              v{APP_VERSION}
            </span>
          </div>
          <span className="hidden text-xs text-muted sm:block">{APP_TAGLINE}</span>
        </div>
      </div>

      <div className="flex items-center gap-2">
        <button
          onClick={toggle}
          className="btn"
          title="Toggle Retail / Advanced view"
        >
          {mode === "advanced" ? "Advanced" : "Retail"}
        </button>

        <select
          className="btn num"
          value={chainId}
          onChange={(e) => switchChain({ chainId: Number(e.target.value) as SupportedChainId })}
        >
          {SUPPORTED_CHAINS.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>

        {isConnected && address ? (
          <button className="btn num" onClick={() => disconnect()}>
            {short(address)}
          </button>
        ) : (
          <button
            className="btn btn-accent"
            disabled={isPending || !injected}
            onClick={() => injected && connect({ connector: injected })}
          >
            {isPending ? "Connecting…" : "Connect"}
          </button>
        )}
      </div>
    </header>
  );
}
