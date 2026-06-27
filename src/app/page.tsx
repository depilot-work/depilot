"use client";

import { useState } from "react";
import { useAccount, useChainId } from "wagmi";
import { isChainDeployed } from "@/lib/contracts";
import { useManagers } from "@/hooks/useManagers";
import { ManagerCard } from "@/components/ManagerCard";
import { HowItWorks } from "@/components/HowItWorks";
import { TreasuryFooter } from "@/components/TreasuryFooter";
import { CreateManagerModal } from "@/components/CreateManagerModal";
import { Notice } from "@/components/ui/Notice";
import { friendlyError } from "@/lib/errors";

export default function HubPage() {
  const { isConnected } = useAccount();
  const chainId = useChainId();
  const deployed = isChainDeployed(chainId);
  const { data: managers, isLoading, error } = useManagers();
  const [createOpen, setCreateOpen] = useState(false);

  const canCreate = isConnected && deployed;

  return (
    <div className="space-y-7">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-[30px] font-semibold leading-none">My Managers</h1>
          <p className="mt-2 text-[13.5px] text-tx2">NFT vaults that custody your stablecoins and earn on Uniswap v4.</p>
        </div>
        <button className="btn-accent" disabled={!canCreate} onClick={() => setCreateOpen(true)}>
          Create manager
        </button>
      </div>

      <CreateManagerModal open={createOpen} chainId={chainId} onClose={() => setCreateOpen(false)} />

      {!isConnected && <Notice title="Connect a wallet">Connect a wallet to view and create managers.</Notice>}

      {isConnected && !deployed && (
        <Notice tone="warn" title="StableLP isn't on this network">
          Switch to a supported chain (Unichain) to use managers.
        </Notice>
      )}

      {isConnected && deployed && (
        <>
          {error && <Notice tone="danger" title="Couldn't load managers">{friendlyError(error)}</Notice>}

          <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-4">
            {managers?.map((m) => (
              <ManagerCard key={m.manager} manager={m.manager} chainId={chainId} blockNumber={m.blockNumber} />
            ))}
            {/* dashed "new manager" tile */}
            <button
              onClick={() => setCreateOpen(true)}
              className="flex min-h-[160px] flex-col items-center justify-center gap-2 rounded-[14px] border border-dashed border-line2 text-tx3 transition hover:border-accent-line hover:text-accent"
            >
              <span className="text-3xl leading-none">+</span>
              <span className="text-[12.5px] font-semibold">New manager</span>
            </button>
          </div>

          {isLoading && <p className="text-[13px] text-tx3">Scanning factory logs…</p>}

          <HowItWorks />

          {!!managers?.length && <TreasuryFooter manager={managers[0].manager} chainId={chainId} />}
        </>
      )}

      {!isConnected && <HowItWorks />}
    </div>
  );
}
