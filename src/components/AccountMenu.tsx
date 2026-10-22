"use client";

import { useEffect, useState } from "react";
import type { Address } from "viem";
import { CHAIN_BY_ID } from "@config/chains";
import { CopyButton } from "@/components/CopyButton";
import { explorerAddrUrl, shortAddr } from "@/lib/format";

// The header's connected-wallet control (task_192). Clicking the address used to disconnect at once —
// a surprise on a control that looks like a label. Now the address opens a menu (explorer link,
// Disconnect), and the copy icon beside it copies the address in one tap.
//
// Props rather than wagmi hooks, so the component is tested without a wallet provider.
export function AccountMenu({
  address,
  chainId,
  onDisconnect,
}: {
  address: Address;
  chainId?: number;
  onDisconnect: () => void;
}) {
  const [open, setOpen] = useState(false);
  // The wallet's chain, not the app's: an unsupported chain has no explorer we can name, so no link.
  const explorer = chainId !== undefined ? CHAIN_BY_ID[chainId]?.blockExplorers?.default : undefined;
  const href = explorerAddrUrl(explorer?.url, address);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const item = "flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-panel-2";

  return (
    <div className="relative">
      <div className="btn num !gap-0 !p-0">
        <button
          type="button"
          className="inline-flex items-center gap-2 py-2 pl-2.5 pr-2 sm:pl-3"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={`Account ${shortAddr(address)}`}
          onClick={() => setOpen((v) => !v)}
        >
          <span className="dot-live" />
          {/* Phone width gets the short form: the header has to fit 360px with the copy icon beside it. */}
          <span className="sm:hidden">{shortAddr(address, 4, 4)}</span>
          <span className="hidden sm:inline">{shortAddr(address)}</span>
          <span className="hidden text-muted sm:inline">▾</span>
        </button>
        <CopyButton value={address} title="Copy address" className="self-stretch border-l border-line2 px-2.5" />
      </div>

      {open && (
        <>
          {/* click-outside backdrop */}
          <button className="fixed inset-0 z-10 cursor-default" aria-hidden tabIndex={-1} onClick={() => setOpen(false)} />
          <div role="menu" className="absolute right-0 z-20 mt-2 w-60 rounded-[10px] border border-border bg-panel p-1 shadow-xl">
            {href && (
              <a role="menuitem" href={href} target="_blank" rel="noopener noreferrer" className={item} onClick={() => setOpen(false)}>
                <span className="flex-1">View on {explorer?.name}</span>
                <span className="text-muted">↗</span>
              </a>
            )}
            <button
              type="button"
              role="menuitem"
              className={`${item} text-danger`}
              onClick={() => {
                setOpen(false);
                onDisconnect();
              }}
            >
              Disconnect
            </button>
          </div>
        </>
      )}
    </div>
  );
}
