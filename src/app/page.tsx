"use client";

import Link from "next/link";
import { useAccount, useChainId } from "wagmi";
import { isChainDeployed } from "@/lib/contracts";
import { useManagers } from "@/hooks/useManagers";
import { ManagerCard } from "@/components/ManagerCard";
import { HowItWorks } from "@/components/HowItWorks";
import { TreasuryFooter } from "@/components/TreasuryFooter";
import { Notice } from "@/components/ui/Notice";
import { friendlyError } from "@/lib/errors";

export default function HubPage() {
  const { isConnected } = useAccount();
  const chainId = useChainId();
  const deployed = isChainDeployed(chainId);
  const { data: managers, isLoading, error } = useManagers();

  const canCreate = isConnected && deployed;

  return (
    <div className="space-y-7">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-[30px] font-semibold leading-none">My Managers</h1>
          <p className="mt-2 text-[13.5px] text-tx2">NFT vaults that custody your stablecoins and earn on Uniswap v4.</p>
        </div>
        <Link
          href="/create"
          aria-disabled={!canCreate}
          className={`btn-accent ${canCreate ? "" : "pointer-events-none opacity-50"}`}
        >
          Create manager
        </Link>
      </div>

      {!isConnected && <Notice title="Connect a wallet">Connect a wallet to view and create managers.</Notice>}

      {isConnected && !deployed && (
        <Notice tone="warn" title="StableLP isn't on this network">
          Switch to a supported chain (Unichain) to use managers.
        </Notice>
      )}

      {isConnected && deployed && (
        <>
          {error && <Notice tone="danger" title="Couldn't load managers">{friendlyError(error)}</Notice>}

          <div className="grid grid-cols-1 gap-[18px] sm:grid-cols-2 lg:grid-cols-3">
            {managers?.map((m) => (
              <ManagerCard key={m.manager} manager={m.manager} chainId={chainId} blockNumber={m.blockNumber} />
            ))}
            {/* dashed "new manager" tile */}
            <Link
              href="/create"
              className="flex min-h-[210px] flex-col items-center justify-center gap-2 rounded-[15px] border border-dashed border-line2 text-tx3 transition hover:border-accent-line hover:text-accent"
            >
              <span className="text-3xl leading-none">+</span>
              <span className="text-[13px] font-semibold">New manager</span>
            </Link>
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
