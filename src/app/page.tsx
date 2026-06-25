"use client";

import Link from "next/link";
import { useAccount, useChainId } from "wagmi";
import { isChainDeployed } from "@/lib/contracts";
import { useManagers } from "@/hooks/useManagers";
import { ManagerCard } from "@/components/ManagerCard";

// HUB — the connected account's managers on the current chain, with aggregates.
export default function HubPage() {
  const { isConnected } = useAccount();
  const chainId = useChainId();
  const deployed = isChainDeployed(chainId);
  const { data: managers, isLoading, error } = useManagers();

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">My Managers</h1>
        {isConnected && deployed ? (
          <Link href="/create" className="btn btn-accent">
            + Create
          </Link>
        ) : (
          <button className="btn btn-accent" disabled>
            + Create
          </button>
        )}
      </div>

      {!isConnected && (
        <div className="panel p-6 text-muted">Connect a wallet to view your managers.</div>
      )}

      {isConnected && !deployed && (
        <div className="panel p-6 text-warn">
          StableLP is not deployed on this chain yet (no factory/lens in{" "}
          <span className="num">deployments.json</span>). Switch chains or deploy the contracts.
        </div>
      )}

      {isConnected && deployed && (
        <>
          {isLoading && <div className="panel p-6 text-muted">Scanning factory logs…</div>}
          {error && (
            <div className="panel p-6 text-danger">Failed to load managers: {String(error)}</div>
          )}
          {!isLoading && !error && (managers?.length ?? 0) === 0 && (
            <div className="panel p-6 text-muted">
              No managers yet. Create one to start providing stable liquidity.
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            {managers?.map((m) => (
              <ManagerCard key={m.manager} manager={m.manager} chainId={chainId} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
