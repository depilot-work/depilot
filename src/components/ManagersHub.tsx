"use client";

import { useState } from "react";
import dynamic from "next/dynamic";
import { useAccount, useChainId } from "wagmi";
import { isChainDeployed } from "@/lib/contracts";
import { useManagers } from "@/hooks/useManagers";
import { ManagerCard } from "@/components/ManagerCard";
import { Notice } from "@/components/ui/Notice";
import { friendlyError } from "@/lib/errors";

// Heavy, rarely-opened wizard (pool discovery + liquidity multicalls + manual entry): code-split so
// its bundle stays out of the /app initial load and only fetches when the user clicks Create.
const CreateManagerModal = dynamic(
  () => import("@/components/CreateManagerModal").then((m) => m.CreateManagerModal),
  { ssr: false },
);

// Wallet-gated app surface (client island). Lives under the server-rendered landing hero; holds all
// the wallet/manager logic that used to be the home page so the marketing content can be server HTML.
export function ManagersHub() {
  const { isConnected } = useAccount();
  const chainId = useChainId();
  const deployed = isChainDeployed(chainId);
  const { data, isLoading, error } = useManagers();
  const managers = data?.managers;
  const [createOpen, setCreateOpen] = useState(false);

  const canCreate = isConnected && deployed;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h2 className="font-display text-[22px] font-semibold leading-none">Your managers</h2>
        <button className="btn-accent" disabled={!canCreate} onClick={() => setCreateOpen(true)}>
          Create manager
        </button>
      </div>

      {createOpen && <CreateManagerModal open chainId={chainId} onClose={() => setCreateOpen(false)} />}

      {!isConnected && <Notice title="Connect a wallet">Connect a wallet to view and create managers.</Notice>}

      {isConnected && !deployed && (
        <Notice tone="warn" title="unisafe isn't on this network">
          Switch to a supported chain (Ethereum, Unichain, Arbitrum or Base) to use managers.
        </Notice>
      )}

      {isConnected && deployed && (
        <>
          {error && (
            <Notice tone="danger" title="Couldn't load managers">
              {friendlyError(error)}
            </Notice>
          )}

          <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-4">
            {managers?.map((m) => (
              <ManagerCard key={m.manager} manager={m.manager} chainId={chainId} blockNumber={m.blockNumber} />
            ))}
            <button
              onClick={() => setCreateOpen(true)}
              className="flex min-h-[160px] flex-col items-center justify-center gap-2 rounded-[14px] border border-dashed border-line2 text-tx3 transition hover:border-accent-line hover:text-accent"
            >
              <span className="text-3xl leading-none">+</span>
              <span className="text-[12.5px] font-semibold">New manager</span>
            </button>
          </div>

          {/* Deliberately neutral: which source is answering is only known once it has, and the
              oracle path now serves most chains in a single request. "Scanning factory logs" was
              accurate when that was the only path; naming it while the oracle may be answering
              would be a guess. */}
          {isLoading && <p className="text-[13px] text-tx3">Loading managers…</p>}
        </>
      )}
    </div>
  );
}
