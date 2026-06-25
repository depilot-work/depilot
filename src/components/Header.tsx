"use client";

import { useAccount, useChainId, useConnect, useDisconnect, useSwitchChain } from "wagmi";
import { SUPPORTED_CHAINS, type SupportedChainId } from "@config/chains";
import { useMode } from "@/mode/ModeProvider";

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
      <div className="flex items-center gap-2">
        <span className="font-mono text-accent">◆ StableLP</span>
        <span className="text-xs text-muted">manager console</span>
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
