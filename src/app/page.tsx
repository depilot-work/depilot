"use client";

import Link from "next/link";
import type { Address } from "viem";
import { useAccount, useChainId } from "wagmi";
import { isChainDeployed } from "@/lib/contracts";
import { useManagers } from "@/hooks/useManagers";
import { useManagerInfo } from "@/hooks/useManagerInfo";
import { ManagerCard } from "@/components/ManagerCard";
import { fmtBps, shortAddr } from "@/lib/format";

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
          {!!managers?.length && <ProtocolInfo manager={managers[0].manager} chainId={chainId} />}
          <div className="grid gap-3 sm:grid-cols-2">
            {managers?.map((m) => (
              <ManagerCard key={m.manager} manager={m.manager} chainId={chainId} blockNumber={m.blockNumber} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

// Protocol-level info (fee + treasury), uniform across this chain's managers — read from the first.
function ProtocolInfo({ manager, chainId }: { manager: Address; chainId: number }) {
  const { data } = useManagerInfo(manager, chainId);
  if (!data) return null;
  return (
    <div className="panel flex flex-wrap items-center gap-x-6 gap-y-1 p-3 text-xs text-muted">
      <span>
        Protocol fee <span className="num text-fg">{fmtBps(data.protocolFeeBps)}</span>
      </span>
      <span>
        Treasury <span className="num text-fg" title={data.treasury}>{shortAddr(data.treasury)}</span>
      </span>
    </div>
  );
}
