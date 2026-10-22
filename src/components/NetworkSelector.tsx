"use client";

import { useState } from "react";
import { useChainId, useSwitchChain } from "wagmi";
import { SUPPORTED_CHAINS, type SupportedChainId } from "@config/chains";
import { isChainDeployed } from "@/lib/contracts";
import { ChainIcon } from "@/components/ChainIcon";

/**
 * Header network selector (ported from uhi9-token-launch-hook/web). Lists every supported chain;
 * chains with the StableLP stack deployed are marked "live", the rest are dimmed "not deployed" but
 * still switchable (switching is a wallet action, independent of deploy status).
 */
export function NetworkSelector() {
  const chainId = useChainId();
  const { switchChain, isPending } = useSwitchChain();
  const [open, setOpen] = useState(false);

  const active = SUPPORTED_CHAINS.find((c) => c.id === chainId);

  return (
    <div className="relative">
      <button className="btn-ghost flex items-center gap-2 !px-2 sm:!px-3" aria-label={active?.name ?? "Unsupported network"} onClick={() => setOpen((v) => !v)}>
        {active && <ChainIcon id={chainId} />}
        {/* Phone width: the icon alone names the chain; the text would push the header past the screen. */}
        <span className={active ? "hidden sm:inline" : "text-warn"}>{active?.name ?? "Unsupported"}</span>
        <span className="text-muted">▾</span>
      </button>

      {open && (
        <>
          {/* click-outside backdrop */}
          <button className="fixed inset-0 z-10 cursor-default" aria-hidden tabIndex={-1} onClick={() => setOpen(false)} />
          <div className="absolute right-0 z-20 mt-2 w-60 rounded-[10px] border border-border bg-panel p-1 shadow-xl">
            {SUPPORTED_CHAINS.map((c) => {
              const live = isChainDeployed(c.id);
              const isActive = c.id === chainId;
              return (
                <button
                  key={c.id}
                  disabled={isPending}
                  onClick={() => {
                    switchChain({ chainId: c.id as SupportedChainId });
                    setOpen(false);
                  }}
                  className={`flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-panel-2 disabled:opacity-50 ${isActive ? "bg-panel-2" : ""}`}
                >
                  <ChainIcon id={c.id} />
                  <span className={`flex-1 ${live ? "" : "text-muted"}`}>{c.name}</span>
                  {live ? (
                    <span className="flex items-center gap-1 text-xs text-accent">
                      <span className="h-1.5 w-1.5 rounded-full bg-accent" />
                      live
                    </span>
                  ) : (
                    <span className="text-xs text-muted/60">not deployed</span>
                  )}
                  {isActive && <span className="text-accent">✓</span>}
                </button>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
