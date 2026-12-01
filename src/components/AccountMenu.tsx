"use client";

import { useEffect, useState } from "react";
import type { Address } from "viem";
import { CHAIN_BY_ID } from "@config/chains";
import { CopyButton } from "@/components/CopyButton";
import { DelegationDialog } from "@/components/DelegationDialog";
import { knownDelegate, type ChainDelegation, type WalletKind } from "@/lib/delegation7702";
import { explorerAddrUrl, shortAddr } from "@/lib/format";

// The header's connected-wallet control (task_192). Clicking the address used to disconnect at once —
// a surprise on a control that looks like a label. Now the address opens a menu (explorer link,
// Disconnect), and the copy icon beside it copies the address in one tap.
//
// task_253: an "EIP-7702 delegation" item — whether this address is delegated on any network, and a popup
// with the delegate and how to remove it in the wallet. The address button carries a "7702" mark when the
// wallet's current network is delegated (neutral for a known wallet's smart account), and a warning one
// when any network is delegated to a contract outside the known wallets' list.
//
// Props rather than wagmi hooks, so the component is tested without a wallet provider.
export function AccountMenu({
  address,
  chainId,
  onDisconnect,
  delegations,
  delegationsLoading = false,
  wallet = "other",
  onRecheckDelegations = () => {},
}: {
  address: Address;
  chainId?: number;
  onDisconnect: () => void;
  delegations?: ChainDelegation[];
  delegationsLoading?: boolean;
  wallet?: WalletKind;
  onRecheckDelegations?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [dialog, setDialog] = useState(false);
  const delegated = (delegations ?? []).filter((d) => d.delegate);
  const unknownDelegate = delegated.some((d) => !knownDelegate(d.delegate!));
  const here = delegated.find((d) => d.chainId === chainId);
  // task_279: a network whose check failed is unknown, not "None" — a delegation there would not show.
  const failed = (delegations ?? []).filter((d) => d.error);
  const status =
    delegationsLoading && !delegations
      ? "Checking…"
      : delegated.length
        ? `Active · ${delegated.length} ${delegated.length === 1 ? "network" : "networks"}`
        : !delegations
          ? "—"
          : failed.length && failed.length === delegations.length
            ? "Could not check"
            : failed.length
              ? `None found · ${failed.length} not checked`
              : "None";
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
          {(unknownDelegate || here) && (
            <span
              data-testid="delegation-mark"
              className={`rounded px-1 text-[10.5px] font-semibold ${unknownDelegate ? "bg-warn/15 text-warn" : "bg-panel-2 text-muted"}`}
              title={unknownDelegate ? "Delegated to an unknown contract (EIP-7702)" : `Delegated on this network: ${knownDelegate(here!.delegate!)?.name}`}
            >
              7702
            </span>
          )}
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
              className={item}
              onClick={() => {
                setOpen(false);
                setDialog(true);
                onRecheckDelegations();
              }}
            >
              <span className="flex-1">EIP-7702 delegation</span>
              <span className={`text-[12px] ${unknownDelegate ? "font-semibold text-warn" : "text-muted"}`}>{status}</span>
            </button>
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
      <DelegationDialog
        open={dialog}
        onClose={() => setDialog(false)}
        address={address}
        delegations={delegations}
        loading={delegationsLoading}
        wallet={wallet}
        onRecheck={onRecheckDelegations}
      />
    </div>
  );
}
